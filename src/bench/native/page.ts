// One local page of all native receipts: no script, no request. Every number is
// computed again from the single runs, and each kind of work has its own table.
import { badge, CSS, escape, table, type Tone } from '../../reporting/render.ts';
import { digestJson } from '../../core/digest.ts';
import type { Observed } from '../hardware/observation.ts';
import { checkManifest } from './manifest.ts';
import { readReceipt, type Receipt, type Row } from './receipt.ts';

export interface Kept { readonly file: string; readonly receipt: Receipt; /** The one that the receipt was made for. */ readonly manifest: unknown }
const TONE: Readonly<Record<Row['verdict'], Tone>> = { met: 'good', 'not met': 'critical', failed: 'critical', invalid: 'critical', 'software only': 'warning', 'fixture only': 'warning', blocked: 'neutral', unsupported: 'neutral' };
const show = (o: Observed, unit = '', by = 1): string => (o.state === 'available' ? escape(`${Number((o.value / by).toPrecision(3))}${unit.replace(' ', '\u00a0')}`) : `<span class="na">N/A</span>`);

export function page(kept: readonly Kept[]): string {
  const all = [...kept].sort((a, b) => b.receipt.at.localeCompare(a.receipt.at)).map((k) => ({ ...k, workloads: checkManifest(k.manifest).manifest.workloads, rows: readReceipt(k.manifest, k.receipt) }));
  const [now, ...before] = all;
  if (!now) throw new Error('there is no receipt');
  // Compare releases on the same recorded system and workload. Software and fixture timings retain their own evidence class.
  const same = (k: (typeof all)[number], id: string): Row | undefined => {
    const [a, b] = [now, k].map((x) => x.workloads.find((w) => w.id === id));
    const [fresh, prior] = [now, k].map((x) => x.receipt.results.find((r) => r.workload === id));
    if (!a || !b || fresh?.status !== 'ran' || prior?.status !== 'ran') return undefined;
    if (digestJson(a) !== digestJson(b) || now.receipt.host.fingerprint !== k.receipt.host.fingerprint
      || digestJson(now.receipt.toolchain) !== digestJson(k.receipt.toolchain)
      || fresh.evidence !== prior.evidence || fresh.device.kind !== prior.device.kind || fresh.device.name !== prior.device.name) return undefined;
    return k.rows.find((row) => row.workload === id && row.verdict !== 'invalid');
  };
  const from = (k: (typeof all)[number]): string => `<code>${escape(k.receipt.commit.slice(0, 8))}</code>`, { cpu } = now.receipt.host;
  const earlier = (id: string): string => {
    const seen = before.flatMap((k) => { const e = same(k, id)?.time.p50; return e?.state === 'available' ? [{ k, p50: e, value: e.value }] : []; });
    if (!seen.length) return '–';
    const [low, high] = [Math.min(...seen.map((e) => e.value)), Math.max(...seen.map((e) => e.value))].map((v) => Number(v.toPrecision(3)));
    return `${show(seen[0]!.p50, ' ms')} at ${from(seen[0]!.k)}${seen.length > 1 ? `<br><small>${low} to ${high} in ${seen.length} receipts</small>` : ''}`;
  };
  const section = (kind: string): string => `<h3>${escape(kind)}</h3>${table(['Workload', 'Timing verdict', 'Evidence', 'Attempts', 'p50', 'p95', 'Limit', 'Outside the kernel', 'Times faster', 'Memory', 'First answer', 'Earlier p50', 'Why'], now.rows.filter((r) => r.class === kind).map((r) => {
    const w = now.workloads.find((x) => x.id === r.workload)!, l = w.limits;
    const result = now.receipt.results.find((x) => x.workload === r.workload);
    const evidence = result?.status === 'ran' && r.verdict !== 'invalid' ? escape(result.evidence) : '–';
    const attempts = r.attempts ? `${r.attempts - r.failures} of ${r.attempts} timed` : '–';
    return [escape(r.workload), badge(TONE[r.verdict], r.verdict), evidence, attempts, show(r.time.p50, ' ms'), show(r.time.p95, ' ms'), [l.p95Ms && `p95 ${l.p95Ms.value} ms`, l.speedup && `${l.speedup.value} times faster`, l.peakBytes && `${Number((l.peakBytes.value / 1e6).toPrecision(3))} MB`].filter(Boolean).map(escape).join('<br>') || '–',
      show(r.outsideMs, ' ms'), show(r.speedup, '×'), show(r.peakBytes, ' MB', 1e6), show(r.cold, ' ms'), earlier(r.workload), r.reasons.map(escape).join('<br>') || '–'];
  }), 'Nothing.')}`;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>Native work, measured</title><style>${CSS}</style></head><body><main>
<h1>Native work, measured</h1>
<p class="soft">Newest receipt: ${escape(now.receipt.at.slice(0, 16).replace('T', ' '))} UTC, commit ${from(now)}, ${escape(cpu.state === 'available' ? `${cpu.value.model} with ${cpu.value.logicalCores} cores` : cpu.reason)}. Every number comes from single runs in that file.</p>
<p>Each workload has its own limits. The evidence column identifies fixture timings, which cannot qualify a workload. Blocked work has no number.</p>
<h2>By kind of work</h2>
${[...new Set(now.rows.map((r) => r.class))].map(section).join('\n')}
<h2>Receipts</h2>
${table(['File', 'Commit', 'Manifest', 'Clean', 'Met', 'Not met or failed', 'No number'], all.map((k) => { const n = (...v: Row['verdict'][]) => String(k.rows.filter((r) => v.includes(r.verdict)).length); return [escape(k.file), from(k), escape(checkManifest(k.manifest).manifest.version), k.receipt.clean ? 'yes' : 'no', n('met'), n('not met', 'failed', 'invalid'), n('blocked', 'unsupported', 'fixture only', 'software only')]; }), 'None.')}
</main></body></html>
`;
}
