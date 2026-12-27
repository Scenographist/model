/** Every case of contracts/research/withdrawal-cases.v1.json, through the compiled index, the compiled search and the Python worker (#293). */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { Lineage } from '../../../src/research/lineage.ts';
import { BARRIERS, Chain, ledgerOptions, MARK, needsAll, programs, Rights, source, type Barrier, type Given, type Programs } from './support.ts';

const CASES = JSON.parse(readFileSync(new URL('../../../contracts/research/withdrawal-cases.v1.json', import.meta.url), 'utf8')) as { barriers: Barrier[]; ways: Record<string, string>; refusals: string[]; whenProgramsStop: string[] };
const scratch = mkdtempSync(join(tmpdir(), 'sceno-withdrawal-'));
after(() => rmSync(scratch, { recursive: true, force: true }));
let journals = 0;

/** Numbers that repeat for one seed (mulberry32). `scripts/withdrawal-chain.ts` sets the seed. */
const seed = Number(process.env.SCENO_WITHDRAWAL_SEED ?? 1);
const dice = (n: number) => { let a = (seed * 0x9e3779b1 + n) | 0; return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32; }; };

const sources = source(), ONE = sources[0]!;
/** What a caller gets where the first file never existed. Everything is compared: hits, scores, counts, places, receipts, notes. */
async function neverSeen(p: Programs, project: string, epoch: number): Promise<Given> {
  const rights = new Rights(project, sources.slice(1)), chain: Chain = new Chain(p, rights, sources.slice(1), new Lineage(ledgerOptions([rights], () => {})));
  rights.epoch = epoch;
  return chain.run();
}
/** No word, digest or ID of the withdrawn file in anything that is given out. */
const clean = (g: Given) => { const text = JSON.stringify(g); for (const t of [MARK, 'RES-0001', ONE.digest, 'number 1 ']) assert.equal(text.includes(t), false, t); };

test('the contract names the barriers that are tried', () => { assert.deepEqual(CASES.barriers, [...BARRIERS]); });

for (const way of Object.keys(CASES.ways)) test(`one file is withdrawn at every step, way: ${way}`, needsAll, async (t) => {
  // The programs remember what was withdrawn, so each case has a project of its own, and the comparison has programs of its own.
  let p = await programs();
  const apart = await programs();
  try {
    for (const [n, barrier] of BARRIERS.entries()) await t.test(barrier, async () => {
      const project = `${way}-${barrier}`, control = await neverSeen(apart, project, way === 'epoch' ? 5 : 4);
      assert.equal(control.refused, null);
      const rights = new Rights(project, sources), other = new Rights(`${project}-other`, sources), path = join(scratch, `j${journals++}`), roll = dice(n);
      let chain!: Chain, second!: Chain, plan: 'announced' | 'evicted' | 'worker' | null = null;
      const evict = async (f: Parameters<Chain['forget']>[0]) => { if (plan === 'worker') throw new Error('interrupted'); await Promise.all([chain.forget(f), second.forget(f)]); };
      const options = ledgerOptions([rights, other], evict, (step) => { if (step === plan) throw new Error('interrupted'); });
      let lineage = Lineage.open(path, options);
      chain = new Chain(p, rights, sources, lineage); second = new Chain(p, other, sources, lineage);
      // The other project holds the same bytes, with the same digests.
      assert.equal((await second.run()).refused, null);
      const theirs = [...second.made];
      let evicted: Promise<void> | null = null;
      const got = await chain.run((b) => {
        if (b !== barrier) return;
        rights.withdraw(ONE.digest);
        if (way === 'silent') return;
        if (way === 'epoch') { rights.epoch = 5; other.epoch = 5; }
        if (way === 'restart') plan = (['announced', 'evicted', 'worker'] as const)[Math.floor(roll() * 3)]!;
        try { ({ evicted } = lineage.withdraw({ kind: 'asset', project, digest: ONE.digest, withdrawn: true })); } catch (e) { assert.equal((e as Error).message, 'interrupted'); }
        evicted?.catch(() => {});
        if (way === 'restart') p.close();
      });
      const allowed = way === 'restart' ? [...CASES.refusals, ...CASES.whenProgramsStop] : CASES.refusals;
      assert.ok(got.refused !== null && allowed.includes(got.refused), `${got.step}: ${got.refused}`);
      if (way === 'restart') {
        lineage.close();
        plan = null;
        p = await programs();
        lineage = Lineage.open(path, options);
        const old = chain;
        chain = new Chain(p, rights, sources, lineage); chain.made.push(...old.made); second = new Chain(p, other, sources, lineage);
        await lineage.settle();
        assert.equal(lineage.pending, 0);
      } else await evicted;
      // Of all that was made, only the other file's text and vector may be left, and nothing after a new epoch.
      const before = [...chain.made], left = before.filter((o) => chain.live(o));
      assert.ok(left.every((o) => (o.stage === 'chunk' || o.stage === 'vector') && way !== 'epoch'), JSON.stringify(left));
      if (barrier !== 'projection' && way !== 'epoch') assert.equal(left.filter((o) => o.stage === 'chunk').length > 0, true, 'the other file stays');
      // What is asked now is answered as if the file had never been there.
      const again = await chain.run();
      assert.deepEqual(again, control);
      clean(again);
      assert.deepEqual(before.filter((o) => !left.includes(o) && o.stage !== 'chunk' && o.stage !== 'vector' && chain.live(o)), [], 'nothing old came back');
      // The other project loses nothing. A new epoch ends all but what was noted.
      assert.deepEqual(theirs.filter((o) => second.live(o) !== (way !== 'epoch' || o.stage === 'memory')), [], 'the other project');
      lineage.close();
    });
  } finally { p.close(); apart.close(); }
});

test('the same bytes, allowed again, start a new life and end no old refusal', needsAll, async () => {
  const p = await programs(), rights = new Rights('project-1', sources);
  try {
    let chain!: Chain;
    const lineage = Lineage.open(join(scratch, 'again'), ledgerOptions([rights], (f) => chain.forget(f)));
    chain = new Chain(p, rights, sources, lineage);
    const first = await chain.run(), before = [...chain.made];
    assert.ok(first.refused === null && JSON.stringify(first).includes(MARK));
    rights.withdraw(ONE.digest);
    // Nobody looks and nobody is told before the new decision.
    rights.regrant(ONE.digest);
    const decided = before.filter((o) => ['proposal', 'receipt', 'memory'].includes(o.stage));
    assert.deepEqual([decided.length, decided.some((o) => chain.live(o))], [3, false]);
    // In the same instant the same words make the same bundle, which the worker was told to forget. It refuses it for ever.
    assert.equal((await chain.run()).refused, 'ACCESS_WITHDRAWN');
    rights.now += 1_000;
    const second = await chain.run();
    assert.deepEqual([second.refused, second.step, JSON.stringify(second).includes(MARK)], [null, 'note', true]);
    assert.equal(decided.some((o) => chain.live(o)), false);
    // News of the first withdrawal comes at last. It ends what was made since, and a new run is possible.
    lineage.withdraw({ kind: 'asset', project: 'project-1', digest: ONE.digest, withdrawn: true });
    rights.now += 1_000;
    assert.equal((await chain.run()).refused, null);
    lineage.close();
  } finally { p.close(); }
});
