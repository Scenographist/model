/**
 * The product's loudness meter (`shared/sound/loudness.ts`) against sums that do not use it.
 *
 *   node --import tsx gpu/temporal/product-loudness.mjs <product checkout>
 *
 * A steady tone has a loudness that follows from its height and from the K weighting at its frequency. The weighting
 * is worked out here from the coefficients that ITU-R BS.1770 prints for 48 kHz. Every signal is made here.
 */
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

const { integratedLoudness, truePeak, kWeighting } = await import(pathToFileURL(resolve(process.argv[2], 'shared/sound/loudness.ts')).href);
const PRINTED = [
  { b: [1.53512485958697, -2.69169618940638, 1.19839281085285], a: [-1.69065929318241, 0.73248077421585] },
  { b: [1, -2, 1], a: [-1.99004745483398, 0.99007225036621] },
];
const power = ({ b, a }, w) => { const at = (c) => c.reduce(([x, y], v, k) => [x + v * Math.cos(k * w), y - v * Math.sin(k * w)], [0, 0]), [n, d] = [at(b), at([1, ...a])]; return (n[0] ** 2 + n[1] ** 2) / (d[0] ** 2 + d[1] ** 2); };
const weight = (hz) => PRINTED.reduce((p, f) => p * power(f, (2 * Math.PI * hz) / 48_000), 1);
const loud = (...parts) => -0.691 + 10 * Math.log10(parts.reduce((s, [height, hz]) => s + (height ** 2 / 2) * weight(hz), 0));
const tone = (rate, hz, height, seconds, phase = 0) => Float32Array.from({ length: Math.round(rate * seconds) }, (_, i) => height * Math.sin((2 * Math.PI * hz * i) / rate + phase));
const join = (...parts) => { const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0)); let at = 0; for (const p of parts) { out.set(p, at); at += p.length; } return out; };
const db = (v) => 10 ** (v / 20), rows = [], row = (what, got, want, allowed) => rows.push({ what, got, want, allowed, ok: want === null ? got === null : got !== null && Math.abs(got - want) <= allowed });

row('largest distance from the printed coefficients', Math.max(...kWeighting(48_000).flatMap((f, i) => [...f.b.map((v, k) => Math.abs(v - PRINTED[i].b[k])), ...f.a.map((v, k) => Math.abs(v - PRINTED[i].a[k]))])), 0, 1e-8);
for (const hz of [40, 100, 997, 2_000, 6_000, 10_000]) row(`${hz} Hz at 48 kHz, half of full scale, LUFS`, integratedLoudness([tone(48_000, hz, 0.5, 5)], 48_000), loud([0.5, hz]), 0.02);
row('997 Hz at full scale on one channel, LUFS (the standard says -3.01)', integratedLoudness([tone(48_000, 997, 1, 5)], 48_000), -3.01, 0.01);
row('1 kHz at -23 dBFS on two channels, LUFS (EBU Tech 3341, case 1)', integratedLoudness([0, 0].map(() => tone(48_000, 1_000, db(-23), 20)), 48_000), -23, 0.1);
row('1 kHz at -33 dBFS on two channels, LUFS (case 2)', integratedLoudness([0, 0].map(() => tone(48_000, 1_000, db(-33), 20)), 48_000), -33, 0.1);
const steps = (...s) => { const x = join(...s.map(([level, seconds]) => tone(48_000, 1_000, db(level), seconds))); return integratedLoudness([x, x], 48_000); };
row('-36, -23 and -36 dBFS for 10, 60 and 10 s, LUFS (case 3)', steps([-36, 10], [-23, 60], [-36, 10]), -23, 0.1);
row('-72, -36, -23, -36 and -72 dBFS, LUFS (case 4)', steps([-72, 10], [-36, 10], [-23, 60], [-36, 10], [-72, 10]), -23, 0.1);
row('-26, -20 and -26 dBFS for 20, 20.1 and 20 s, LUFS (case 5)', steps([-26, 20], [-20, 20.1], [-26, 20]), -23, 0.1);
for (const rate of [44_100, 96_000]) row(`997 Hz at ${rate} Hz, half of full scale, LUFS`, integratedLoudness([tone(rate, 997, 0.5, 5)], rate), loud([0.5, 997]), 0.02);
row('0.39 s, LUFS', integratedLoudness([tone(48_000, 997, 0.5, 0.39)], 48_000), null, 0);
row('silence, LUFS', integratedLoudness([new Float32Array(96_000)], 48_000), null, 0);
row('nothing, LUFS', integratedLoudness([], 48_000), null, 0);
// The samples miss the top of the wave: they are all at 0.707 of it. EBU Tech 3341 allows a meter +0.2 and -0.4 dB.
for (const [part, phase] of [[4, Math.PI / 4], [6, Math.PI / 6], [8, Math.PI / 8]]) { const x = tone(48_000, 48_000 / part, 0.5, 0.5, phase); for (let i = 0; i < 4_800; i++) { x[i] *= i / 4_800; x[x.length - 1 - i] *= i / 4_800; } row(`true peak of a tone at a ${part}th of the rate, dBTP; its samples alone say ${(20 * Math.log10(x.reduce((m, v) => Math.max(m, Math.abs(v)), 0))).toFixed(2)}`, truePeak([x], 48_000), 20 * Math.log10(0.5), 0.2); }
console.log(JSON.stringify({ checks: rows.length, wrong: rows.filter((r) => !r.ok).length, rows }, null, 1));
