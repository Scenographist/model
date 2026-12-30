/** Summarize the two independent seed replays from a saved sequence receipt. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { quantile } from '../src/bench/native/buffer-reuse.ts';
import { digestJson } from '../src/core/digest.ts';
import { chooseMeasuredPath, type ReviewedTransfer, type TransferLimits, type TransferObservation } from '../src/native/buffer-dispatch.ts';

interface Row {
  workload: string;
  size: number;
  split: string;
  count: number;
  observedResults: number;
  wrongAnswers: number;
  heldWorkerBytes: number;
  verdicts: {
    path: 'direct' | 'held' | 'batch' | 'indexed';
    p50: number;
    p95: number | null;
    directP95: number | null;
    pairedMedianRatio: number;
  }[];
  samples: {
    path: string;
    ms: number;
    setupMs: number;
    releaseMs: number;
    firstMs: number;
    laterMs: number[];
    payloadBytes: number;
    replyBytes: number;
    heldSourceBytes: number;
    peakChildBytes: number | null;
    callerRssBytes: number;
    geometryIntakes: number;
    repeatedGeometryBytes: number;
  }[][];
}

const manifest = JSON.parse(readFileSync(new URL('../benchmarks/native/buffer-sequences.v1.json', import.meta.url), 'utf8')) as {
  limits: TransferLimits; workloads: { id: string; kind: 'mesh' | 'boxes' | 'scene'; size: number }[]; queries: number[];
};
const files = process.argv.slice(2);
assert.ok(files.length, 'pass one or more receipts from the same manifest');
const receipts = files.map((name) => JSON.parse(readFileSync(name, 'utf8')) as { manifestSha256: string; rows: Row[] });
for (const r of receipts) assert.equal(r.manifestSha256, digestJson(manifest), 'receipt belongs to another manifest');
const rows = receipts.flatMap((r) => r.rows), index = new Map(rows.map((r) => [JSON.stringify([r.workload, r.count, r.split]), r]));
assert.equal(index.size, rows.length, 'the same observation was supplied twice');
const get = (workload: string, count: number, split: string): Row | undefined => index.get(JSON.stringify([workload, count, split]));
const observations = (r?: Row): TransferObservation[] => {
  const directMedianMs = r?.verdicts.find((v) => v.path === 'direct')?.p50;
  if (!r || directMedianMs === undefined) return [];
  return r.verdicts.flatMap((v) => {
    const { path } = v;
    return path === 'held' || path === 'batch'
      ? [{ ...v, path, count: r.count, medianMs: v.p50, directMedianMs, wrongAnswers: r.wrongAnswers }]
      : [];
  });
};
const show = (v: number | null): string => v === null ? '—' : v.toFixed(2);
const peak = (values: (number | null)[]): number | null => {
  const found = values.flatMap((n) => n === null ? [] : [n]);
  return found.length ? Math.max(...found) : null;
};
const details = rows.flatMap((r) => r.verdicts.map((v) => {
  const spans = r.samples.flatMap((group) => group.filter((x) => x.path === v.path));
  const ratios = r.samples.map((group) => group.find((x) => x.path === v.path)!.ms / group.find((x) => x.path === 'direct')!.ms);
  return {
    workload: r.workload, size: r.size, count: r.count, split: r.split, ...v,
    pairRatioP05: ratios.length >= 20 ? quantile(ratios, 0.05) : null,
    pairRatioP95: ratios.length >= 20 ? quantile(ratios, 0.95) : null,
    setupP50: quantile(spans.map((s) => s.setupMs), 0.5), setupP95: spans.length >= 20 ? quantile(spans.map((s) => s.setupMs), 0.95) : null,
    releaseP50: quantile(spans.map((s) => s.releaseMs), 0.5), releaseP95: spans.length >= 20 ? quantile(spans.map((s) => s.releaseMs), 0.95) : null,
    firstP50: quantile(spans.map((s) => s.firstMs), 0.5), firstP95: spans.length >= 20 ? quantile(spans.map((s) => s.firstMs), 0.95) : null,
    laterP50: quantile(spans.flatMap((s) => s.laterMs), 0.5), laterP95: spans.length >= 20 ? quantile(spans.flatMap((s) => s.laterMs), 0.95) : null,
    payloadBytes: quantile(spans.map((s) => s.payloadBytes), 0.5), replyBytes: quantile(spans.map((s) => s.replyBytes), 0.5),
    geometryIntakes: quantile(spans.map((s) => s.geometryIntakes), 0.5),
    redundantBytes: quantile(spans.map((s) => s.repeatedGeometryBytes), 0.5),
    peakChildBytes: peak(spans.map((s) => s.peakChildBytes)),
    callerRssBytes: peak(spans.map((s) => s.callerRssBytes)),
    heldSourceBytes: peak(spans.map((s) => s.heldSourceBytes)),
    heldWorkerBytes: v.path === 'held' ? r.heldWorkerBytes : 0,
  };
}));
console.log('| Workload | Count | Verify direct p50 / p95 (ms) | Verify held p50 / p95 (ms) | Verify batch p50 / p95 (ms) | Verify indexed p50 / p95 (ms) | Candidate for review |');
console.log('|---|---:|---:|---:|---:|---:|---|');
const capabilities = { mesh: 'mesh.topology', boxes: 'boxes.ask', scene: 'scene.ask' } as const;
const reviewCandidates: ReviewedTransfer[] = [];
for (const { id, kind, size } of manifest.workloads) for (const count of manifest.queries) {
  const dev = get(id, count, 'development'), verify = get(id, count, 'verification');
  const policy = chooseMeasuredPath(observations(dev), observations(verify), count, manifest.limits);
  if (policy !== 'direct') reviewCandidates.push({ workload: id, size, capability: capabilities[kind], count, path: policy });
  const latency = (path: string) => {
    const v = verify?.verdicts.find((o) => o.path === path);
    return v ? `${show(v.p50)} / ${show(v.p95)}` : '—';
  };
  console.log(`| ${id} | ${count} | ${latency('direct')} | ${latency('held')} | ${latency('batch')} | ${latency('indexed')} | ${policy} |`);
}
console.log(JSON.stringify({ observedResults: rows.reduce((a, v) => a + v.observedResults, 0), wrongAnswers: rows.reduce((a, v) => a + v.wrongAnswers, 0), reviewCandidates, details }));
