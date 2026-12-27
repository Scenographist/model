// The recipe that the product's agent starts for native work: node recipe.mjs <attempt folder>.
// It runs `sceno-job`, which lies beside it, checks what came back, and writes a receipt.
//
// Lease, cancelling, limits, retries and signing stay with the agent. It kills the whole process group, so `sceno-job`
// must stay in that group. The files hold nothing that differs between two attempts, so a retry has the same digests.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

const WORK = {
  'native.light@1': { work: 'light', device: 'cpu', output: 'light', list: 'lux' },
  'native.rays@1': { work: 'rays', device: 'cpu', output: 'hits', list: 'hits' },
  'native.rays.simulated@1': { work: 'rays', device: 'software', output: 'hits', list: 'hits' },
  'native.rays.gpu@1': { work: 'rays', device: 'hardware', output: 'hits', list: 'hits' },
};
const CLASS = { cpu: 'cpu', software: 'gpu-simulated', hardware: 'gpu' };
// The product's names for what a result proves (shared/fleet.ts). A GPU result stays unqualified.
export const EVIDENCE = { cpu: 'cpu-reference', 'gpu-simulated': 'simulated-gpu', gpu: 'unqualified-gpu-report' };
const NOTICE = 'A planning estimate. It certifies nothing about light, structures, electricity or safety.';

/** Whether the answer fits the question, number by number. */
const FITS = {
  light: (rows, { points, lights }) => rows.length === points.length && rows.every(r => Array.isArray(r) && r.length === lights.length && r.every(v => Number.isFinite(v) && v >= 0)),
  rays: (hits, { rays, boxes }) => hits.length === rays.length && hits.every(h => h === null
    || (Array.isArray(h) && h.length === 2 && Number.isInteger(h[0]) && h[0] >= 0 && h[0] < boxes.length && Number.isFinite(h[1]) && h[1] >= 0)),
};
const refuse = (code, why) => Object.assign(new Error(why), { code });
const file = async name => { const bytes = await readFile(name); return { bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }; };

function start(program, args, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    child.stdout.on('data', d => { out = (out + d).slice(0, 4000); });
    child.stderr.on('data', d => { err = (err + d).slice(-300); });
    child.on('error', e => reject(refuse('NOT_STARTED', e.message)));
    child.on('close', (code, signal) => (code === 0 ? resolve(out) : reject(refuse('NATIVE_FAILED', `sceno-job ended with ${signal ?? code}: ${err.trim()}`))));
  });
}

async function main(dir) {
  const job = JSON.parse(await readFile(path.join(dir, 'job.json'), 'utf8'));
  const name = `${job.recipe.id}@${job.recipe.version}`, task = Object.hasOwn(WORK, name) ? WORK[name] : null;
  if (!task) throw refuse('UNKNOWN_RECIPE', name);
  const { threads = 1, ...other } = job.params ?? {};
  if (Object.keys(other).length) throw refuse('BAD_PARAMS', `unknown: ${Object.keys(other).join(', ').slice(0, 100)}`);
  if (!Number.isInteger(threads) || threads < 1 || threads > 64) throw refuse('BAD_PARAMS', 'threads is a number from 1 to 64');
  // Without both files nobody could tell what a result belongs to.
  if (job.outputs.map(o => o.name).sort().join() !== [task.output, 'receipt'].sort().join()) throw refuse('BAD_OUTPUTS', `the outputs are ${task.output} and receipt`);
  const program = path.join(import.meta.dirname, 'sceno-job'), scene = path.join(dir, 'in/scene'), result = path.join(dir, 'result');
  console.log('checkpoint input read');
  const [input, engine] = await Promise.all([file(scene), file(program)]);
  const report = JSON.parse(await start(program, [task.work, task.device, String(threads), scene, result], dir));
  console.log('checkpoint computed');
  // Success needs all three: the kind of device that was asked for, a whole file, and an answer that fits every question.
  if (report.device?.class !== CLASS[task.device]) throw refuse('WRONG_DEVICE', `ran on ${report.device?.class}`);
  const bytes = await readFile(result), asked = JSON.parse(await readFile(scene, 'utf8')), answers = JSON.parse(bytes)[task.list];
  if (!Array.isArray(answers) || report.items !== answers.length || !FITS[task.work](answers, asked)) throw refuse('INCOMPLETE', 'the answer does not fit the question');
  const receipt = {
    schema: 'scenographist.native-job/1', recipe: job.recipe, evidence: EVIDENCE[report.device.class], device: report.device, params: { threads },
    program: { name: 'sceno-job', ...engine }, inputs: [{ name: 'scene', ...input }], outputs: [{ name: task.output, ...await file(result) }], notice: NOTICE,
  };
  const files = { [task.output]: bytes, receipt: JSON.stringify(receipt) };
  for (const slot of job.outputs) await writeFile(path.join(dir, slot.path), files[slot.name]);
  await rm(result);
}

if (process.argv[1] && realpathSync(process.argv[1]) === import.meta.filename) main(process.argv[2]).catch(e => { process.stderr.write(`refused ${e.code ?? e.name}: ${e.message}\n`); process.exit(2); });
