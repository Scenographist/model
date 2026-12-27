// The cases that ml/tests/vision/test_measure.py runs in Python as well.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { measure, type Axis } from '../../src/multimodal/measure.ts';
import type { Observation, View } from '../../src/multimodal/observe.ts';

type Line = readonly [string, string, number, number, number, number];
interface Case { name: string; view: View; target: string; axis: Axis; lines: Line[]; notes?: string[]; metres?: number; reason?: string }
const file = JSON.parse(readFileSync(new URL('../../contracts/ml/vision/measure-cases.v1.json', import.meta.url), 'utf8')) as { sigma: number; cases: Case[] };

for (const c of file.cases) test(`measure: ${c.name}`, () => {
  const provenance = { project: 'p', asset: 'a', sourceDigest: 'd', page: 0, view: c.view } as unknown as Observation['provenance'];
  const seen = c.lines.map(([id, text, x1, y1, x2, y2]): Observation => ({ id, kind: 'segment', label: { untrusted: true, text }, points: [{ x: x1, y: y1 }, { x: x2, y: y2 }], sigmaPx: file.sigma, occluded: false, confidence: { value: 1, calibration: null }, provenance }));
  const notes = (c.notes ?? []).map((text, i): Observation => ({ id: `n${i}`, kind: 'text', label: { untrusted: true, text }, points: [{ x: 500, y: 20 * i }], sigmaPx: file.sigma, occluded: false, confidence: { value: 1, calibration: null }, provenance }));
  const m = measure({ target: c.target, axis: c.axis }, [...seen, ...notes]);
  if (m.status === 'measured') assert.ok(c.metres !== undefined && Math.abs(m.metres - c.metres) < 1e-9, `${m.metres}`);
  else assert.equal(m.reason, c.reason);
});
