// Gives the same written requests to the product's router and to the brief reader, and compares what they understood (#399).
//   node scripts/compare-request-routing.mjs --offline --product <commit> --clone DIR [--out FILE]
//   node scripts/compare-request-routing.mjs --verify FILE --clone DIR      does this report still say what happens here?
// Needs SCENO_ML_PYTHON (Python with ml/uv.lock). No model, provider, price or database is reachable, and nothing is written.
// Exit code 0: compared, and nothing went on that should not. 1: failed. 2: the input was refused. 3: blocked.
// A disagreement is a finding and no failure. The report qualifies nothing.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';

const end = (code, text) => { console.error(text); process.exit(code); };
let v;
try { ({ values: v } = parseArgs({ options: { offline: { type: 'boolean' }, product: { type: 'string' }, clone: { type: 'string', default: process.env.SCENO_PRODUCT_PATH }, out: { type: 'string' }, verify: { type: 'string' } } })); } catch (e) { end(2, e.message); }
const old = v.verify ? JSON.parse(readFileSync(v.verify, 'utf8')) : null, commit = v.product ?? old?.product.commit;
if (!old && !v.offline) end(2, 'say --offline: this never uses a network');
if (!/^[0-9a-f]{40}$/.test(commit ?? '')) end(2, '--product has to be a full commit');
if (!v.clone || !existsSync(v.clone)) end(3, 'blocked: --clone or SCENO_PRODUCT_PATH has to name a clone of the product');
const python = process.env.SCENO_ML_PYTHON;
if (!python || !existsSync(python)) end(3, 'blocked: SCENO_ML_PYTHON has to name a Python with ml/uv.lock');

const { compare, problems, stable } = await import('../tests/integration/request-routing/report.ts');
let report;
try { report = await compare({ clone: resolve(v.clone), commit, python }); } catch (e) { end(e.blocked ? 3 : 1, `${e.blocked ? 'blocked' : 'failed'}: ${e.blocked ? e.message : e.stack}`); }
if (v.out) writeFileSync(v.out, `${JSON.stringify(report, null, 1)}\n`);
for (const [name, s] of Object.entries(report.sets)) {
  console.log(`${name}: ${s.cases} requests, ${s.disagreements.length} read differently, ${s.both} right by both`);
  for (const [who, at] of [['product router', s.product], ['model reader', s.model]]) console.log(`  ${who}: ${at.complete} of ${s.cases} right, ${at.falseProceeds.length} went ahead wrongly${at.falseProceeds.length ? ` (${at.falseProceeds.join(', ')})` : ''}`);
}
console.log(`p95 for one request: product ${report.time.product.p95Ms} ms, model reader ${report.time.model.p95Ms} ms`);
console.log(`${report.preview.length} may go to the offline preview (${report.preview.join(', ')}), ${report.changes.stopped} of ${report.changes.tried} later changes were noticed`);
console.log(`supported product: ${report.supported.state}${report.supported.missing.length ? `, because ${report.supported.missing[0]} is not there` : ''}`);
const wrong = [...problems(report), ...(old && stable(old) !== stable(report) ? ['the report says something else than this run'] : [])];
if (wrong.length) end(1, `failed:\n${wrong.map((p) => `- ${p}`).join('\n')}`);
console.log('compared. This qualifies neither of them');
