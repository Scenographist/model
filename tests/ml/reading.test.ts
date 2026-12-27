// What the Python reader sees on a page of a PDF, measured again by the existing code.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { draft } from '../../src/multimodal/draft.ts';
import { measure } from '../../src/multimodal/measure.ts';
import { observe, type Reader, type Reading } from '../../src/multimodal/observe.ts';
import { asset, grant } from '../production/rights/helpers.ts';
import { Desk, sha256 } from '../multimodal/helpers.ts';

const file = JSON.parse(readFileSync(new URL('../../contracts/ml/vision/reading.v1.json', import.meta.url), 'utf8')) as { pdfBase64: string; page: number; reading: Reading };
const bytes = Buffer.from(file.pdfBase64, 'base64'), digest = sha256(bytes);
const python: Reader = { id: 'python-pdf', version: '1', synthetic: true, hosted: false, calibration: null, read: (b) => { assert.equal(sha256(b), digest); return file.reading; } };

test('a page read in Python becomes a suggestion with its evidence, and stays unconfirmed', () => {
  const desk = new Desk(), request = desk.add('drawing', { marks: [], width: 400, height: 300, page: file.page });
  desk.graph.addAsset(asset('plan', { digest }));
  desk.graph.addGrant(grant('plan', { actions: ['parse'] }));
  const seen = observe(desk.graph, python, { ...request, load: () => bytes, reference: { ...request.reference, asset: 'plan', digest } });
  const found = draft('width', measure({ target: 'Riser', axis: 'width' }, seen), seen);
  // 200 points are 4 m, so 100 points are 2 m. The page is 400 by 300 points, and the riser is 100 above its lower edge.
  const s = found.suggestion;
  assert.ok(s && Math.abs(s.intent.metres - 2) < 1e-9 && Math.abs(s.intent.metresPerUnit - 0.02) < 1e-12);
  assert.deepEqual([s.status, s.confidence, s.locator.kind, s.locator.page, s.digest], ['suggested', 'unverified', 'pdf', 2, digest]);
  assert.ok(Math.abs(s.locator.region.left - 49.95 / 400) < 1e-9 && Math.abs(s.locator.region.bottom - 200.05 / 300) < 1e-9);
  assert.equal(found.evidence.length, 3);
});
