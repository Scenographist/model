/**
 * Times code retrieval on this computer, without a model:
 *   node bin/run.mjs scripts/measure-retrieval-time.ts <product clone> [repetitions]
 * The corpus is every declaration of the pinned product. Exact and lexical search only. Prints a usage receipt.
 */
import { digestJson, sha256 } from '../src/core/digest.ts';
import { describeHost } from '../src/bench/hardware/host.ts';
import { type Attempt, usageReceipt, type UsagePlan } from '../src/bench/usage/index.ts';
import { openIndex, retrievalSymbols } from '../src/index/index.ts';
import { buildInventory, openProduct, readLock } from '../src/product/index.ts';
import { RetrievalEngine } from '../src/retrieval/engine.ts';
import { intact, subjectOf, symbolChunks } from '../src/retrieval/corpus.ts';

const [clone, times = '3'] = process.argv.slice(2);
if (!clone) throw new Error('usage: measure-retrieval-time.ts <product clone> [repetitions]');
const repetitions = Number(times), PROJECT = 'scenographist', PER_KIND = 8;
const reader = openProduct(clone, readLock(new URL('../contracts/product-lock.json', import.meta.url)));
const { records } = retrievalSymbols(await openIndex(reader, (await buildInventory(reader)).inventory));
const chunks = symbolChunks(records, { project: PROJECT, license: null, classification: ['public'] });

// Evenly spread over the corpus, so nobody picks the easy ones.
const every = (n: number): typeof records => Array.from({ length: n }, (_, i) => records[Math.floor(((i + 0.5) * records.length) / n)]!);
const spaced = (name: string): string => name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/_/g, ' ').toLowerCase();
const texts = new Map<string, string>([
  ...every(PER_KIND).map((r, i) => [`name-${i + 1}`, r.symbol] as const),
  ...every(PER_KIND).map((r, i) => [`words-${i + 1}`, `${spaced(r.symbol)} in ${r.path.split('/').slice(0, 2).join(' ')}`] as const),
  ...Array.from({ length: PER_KIND }, (_, i) => [`absent-${i + 1}`, `noSuchSymbol${sha256(String(i)).slice(0, 8)}Xy`] as const),
]);
const plan: UsagePlan = {
  id: 'code-retrieval', evidence: 'measured', taskIds: [...texts.keys()], repetitions, concurrency: 1, workloadDigest: digestJson({ commit: reader.commit, chunks: chunks.map((c) => c.id).sort(), texts: [...texts] }),
  subject: { name: 'RetrievalEngine exact+lexical', version: `node ${process.versions.node}`, modelDigest: null, quantization: null, settingsDigest: digestJson({ arms: ['exact', 'lexical'], cacheSize: 1, limit: 5 }) },
};
// Permission checks run as in use, with an allow-all policy: they are part of every query's time.
const engine = new RetrievalEngine({ chunks, cacheSize: 1, now: () => 0, policy: { decide: () => ({ allow: true, reason: 'timing run' }) }, admission: { epoch: () => 1, check: () => ({ granted: true, epoch: 1, reason: 'timing run' }) } });
const ask = (text: string): { ms: number; found: boolean; digest: string } => {
  const start = performance.now(), a = engine.query({ principal: 'timing', project: PROJECT, purpose: 'retrieval', commit: reader.commit, text }), ms = performance.now() - start;
  return { ms, found: a.status === 'found', digest: digestJson(a.hits.map((h) => [h.locator.source, h.locator.startLine, h.textDigest])) };
};
// The first query builds the search table. That is the load, not a query.
const loadMs = ask('warm up').ms, attempts: Attempt[] = [];
for (let repetition = 1; repetition <= repetitions; repetition++) for (const [taskId, text] of texts) {
  const cpu = process.cpuUsage(), used = (): number => { const u = process.cpuUsage(cpu); return (u.user + u.system) / 1000; };
  let r: ReturnType<typeof ask> | null = null, failure: string | null = null;
  // An error is one failed attempt, and the others still run.
  try { r = ask(text); } catch (e) { failure = e instanceof Error ? e.name : 'error'; }
  attempts.push({
    taskId, repetition, status: !r ? 'failed' : r.found ? 'completed' : 'refused', failure, wallMs: r?.ms ?? null, cpuMs: used(), peakDeviceMemoryBytes: null, loadMs: attempts.length ? null : loadMs, contextTokens: null, inputTokens: null, outputTokens: null,
    toolCalls: 0, retrievalMs: r ? [r.ms] : null, peakMemoryBytes: process.resourceUsage().maxRSS * 1024, outputDigest: r?.digest ?? null, billed: null,
  });
}
// What the checks before and after ranking cost by themselves: every chunk is digested to show that it was not altered and to look up its grant.
const checks = [1, 2, 3].map(() => { const start = performance.now(); for (const c of chunks) { intact(c); subjectOf(c); subjectOf(c); } return performance.now() - start; }).sort((a, b) => a - b)[1];
const receipt = usageReceipt(plan, describeHost(), attempts);
const kinds = Object.fromEntries(['name', 'words', 'absent'].map((k) => {
  const mine = attempts.filter((a) => a.taskId.startsWith(k)), ms = mine.flatMap((a) => (a.wallMs === null ? [] : [a.wallMs])).sort((a, b) => a - b);
  return [k, { attempts: mine.length, answered: mine.filter((a) => a.status === 'completed').length, p50Ms: ms[Math.ceil(ms.length / 2) - 1], maxMs: ms.at(-1) }];
}));
console.log(JSON.stringify({ corpus: { commit: reader.commit, chunks: chunks.length }, oneCheckOfAllChunksMs: checks, kinds, receipt }, null, 1));
