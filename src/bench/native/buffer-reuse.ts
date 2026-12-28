// What reuse of sent geometry has to reach (#326), and whether a receipt shows it. Everything is computed again from single timings.
import { digestJson } from '../../core/digest.ts';
import { Refusal } from '../../core/refusal.ts';

export interface ReuseWorkload { readonly id: string; readonly kind: 'mesh' | 'boxes'; readonly capability: 'mesh.topology' | 'boxes.ask'; readonly outer?: number; readonly inner?: number; readonly faces?: number; readonly order?: string; readonly side?: number; readonly boxes?: number; readonly questions?: number }
interface Limit { readonly value: number; readonly why: string }
export interface ReuseManifest {
  readonly schema: 'scenographist-model.native-buffer-reuse/v1'; readonly workloads: readonly ReuseWorkload[]; readonly queries: readonly number[];
  readonly limits: { readonly wrongAnswers: Limit; readonly warmSpeedup: Limit; readonly geometryBytesSentAgain: Limit; readonly heldBytes: Limit };
}
export interface ReuseResult {
  readonly workload: string;
  /** Milliseconds of single questions, in the order in which they were asked. */
  readonly ms: { readonly cold: readonly number[]; readonly warm: readonly number[]; readonly incumbent: readonly number[] };
  readonly attempts: number; readonly wrong: number;
  readonly geometryBytes: number; readonly questionBytes: number; readonly geometryBytesSentAgain: number; readonly heldBytes: number;
}
export interface ReuseReceipt { readonly manifestSha256: string; readonly results: readonly ReuseResult[] }
/** The value below which this share of all values lies. The 95th percentile needs 20 values. */
export function quantile(xs: readonly number[], q: number): number | null {
  if (!xs.length || (q > 0.5 && xs.length < 20)) return null;
  return [...xs].sort((a, b) => a - b)[Math.ceil(q * xs.length) - 1]!;
}
export interface Verdict { readonly workload: string; readonly p50: { readonly cold: number; readonly warm: number; readonly incumbent: number }; readonly p95: { readonly cold: number | null; readonly warm: number | null; readonly incumbent: number | null }; readonly coldSpeedup: number; readonly warmSpeedup: number; readonly missed: readonly string[] }

export function judge(manifest: ReuseManifest, receipt: ReuseReceipt): Verdict[] {
  if (receipt.manifestSha256 !== digestJson(manifest)) throw new Refusal('BENCHMARK_MANIFEST', 'the receipt was made for other limits');
  if (receipt.results.map((r) => r.workload).join() !== manifest.workloads.map((w) => w.id).join()) throw new Refusal('BENCHMARK_MANIFEST', 'the receipt has other workloads');
  return receipt.results.map((r) => {
    const all = [r.ms.cold, r.ms.warm, r.ms.incumbent], { limits: l } = manifest;
    if (all.some((xs) => !xs.length || xs.some((x) => !(Number.isFinite(x) && x > 0)))) throw new Refusal('BENCHMARK_MANIFEST', `${r.workload}: a time is missing`);
    const [cold, warm, incumbent] = all.map((xs) => quantile(xs, 0.5)!) as [number, number, number], [c, w, i] = all.map((xs) => quantile(xs, 0.95)) as [number | null, number | null, number | null];
    const missed: string[] = [], warmSpeedup = incumbent / warm;
    if (r.wrong > l.wrongAnswers.value) missed.push(`${r.wrong} of ${r.attempts} answers are wrong`);
    if (!(warmSpeedup >= l.warmSpeedup.value)) missed.push(`${warmSpeedup.toFixed(2)} times as fast, the limit is ${l.warmSpeedup.value}`);
    if (r.geometryBytesSentAgain > l.geometryBytesSentAgain.value) missed.push(`${r.geometryBytesSentAgain} bytes of the geometry were sent again`);
    if (r.heldBytes > l.heldBytes.value) missed.push(`${r.heldBytes} bytes are held`);
    return { workload: r.workload, p50: { cold, warm, incumbent }, p95: { cold: c, warm: w, incumbent: i }, coldSpeedup: incumbent / cold, warmSpeedup, missed };
  });
}
