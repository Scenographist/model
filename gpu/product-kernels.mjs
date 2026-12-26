// Runs the product's twelve kernels through native/crates/sceno-gpu and lets the product's own check judge the numbers.
// The shader, the records and the limits are read from the product checkout. Nothing of them is copied here.
//
//   cd <product> && node --import tsx <this file> <sceno-gpu> [hardware]
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const [binary, kind] = process.argv.slice(2), product = process.cwd();
if (!binary || (kind && kind !== 'hardware')) { console.error('usage: product-kernels.mjs <sceno-gpu> [hardware]'); process.exit(2); }
const { qualify } = await import(pathToFileURL(path.join(product, 'native/render/kernels/qualify.ts')).href);
const shader = path.join(product, 'scripts/backend-spike/src/conformance.wgsl');
const { result, evidence, problems, device, identicalRuns, specSha256, expectedSha256, verdicts } = await qualify(path.resolve(binary), ['kernels', shader, ...(kind ? [kind] : [])]);
console.log(JSON.stringify({ result, evidence, problems, device: device && { name: device.name, type: device.type, driver: device.driver, driverInfo: device.driverInfo }, identicalRuns, specSha256, expectedSha256,
  kernels: new Set(verdicts.map((v) => v.kernel)).size, cases: verdicts.length, passed: verdicts.filter((v) => v.pass).length, records: verdicts.reduce((n, v) => n + v.records, 0), scored: verdicts.reduce((n, v) => n + v.scored, 0) }, null, 2));
process.exitCode = result === 'kernels-pass' && (!kind || evidence === 'gpu-reported') ? 0 : 1;
