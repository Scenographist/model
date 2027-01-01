/** Shared by whole.test.ts and restart.test.ts. Every case of contracts/research/withdrawal-cases.v1.json, through the compiled index, the compiled search and the Python worker (#293). */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, type TestContext } from 'node:test';
import { Lineage } from '../../../src/research/lineage.ts';
import { BARRIERS, Chain, ledgerOptions, MARK, programs, Rights, source, type Barrier, type Given, type Programs } from './support.ts';

export const CASES = JSON.parse(readFileSync(new URL('../../../contracts/research/withdrawal-cases.v1.json', import.meta.url), 'utf8')) as { barriers: Barrier[]; ways: Record<string, string>; refusals: string[]; whenProgramsStop: string[]; /** Where a run stops, and with which refusal, while the programs keep running. */ stops: Record<Barrier, [string, string]> };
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

export const every = async (t: TestContext, way: string): Promise<void> => {
  // The programs remember what was withdrawn, so each case has a project of its own, and the comparison has programs of its own.
  let p = await programs();
  const apart = await programs();
  try {
    for (const [n, barrier] of BARRIERS.entries()) await t.test(barrier, async () => {
      const project = `${way}-${barrier}`, control = await neverSeen(apart, project, way === 'epoch' ? 5 : 4);
      assert.equal(control.refused, null);
      const rights = new Rights(project, sources), other = new Rights(`${project}-other`, sources), dir = mkdtempSync(join(scratch, 'journal-'));
      const path = join(dir, 'lineage'), checkpoint = join(scratch, `mark${journals++}`), roll = dice(n);
      let chain!: Chain, second!: Chain, plan: 'announced' | 'evicted' | 'worker' | null = null, next: ReturnType<typeof programs> | null = null;
      const evict = async (f: Parameters<Chain['forget']>[0]) => { if (plan === 'worker') throw new Error('interrupted'); await Promise.all([chain.forget(f), second.forget(f)]); };
      const options = { ...ledgerOptions([rights, other], evict, (step) => { if (step === plan) throw new Error('interrupted'); }), checkpoint };
      let lineage = Lineage.open(path, options);
      chain = new Chain(p, rights, sources, lineage); second = new Chain(p, other, sources, lineage);
      // The other project holds the same bytes, with the same digests.
      assert.equal((await second.run()).refused, null);
      const theirs = [...second.made];
      const backup = barrier === 'note' && way === 'restart' ? readFileSync(path) : null;
      let evicted: Promise<void> | null = null, ended: Promise<void> | null = null, given: string[] = [];
      const old = p, got = await chain.run((b) => {
        if (b !== barrier) return;
        given = Object.keys(chain.out);
        rights.withdraw(ONE.digest);
        if (way === 'silent') return;
        if (way === 'epoch') { rights.epoch = 5; other.epoch = 5; }
        if (way === 'restart') plan = (['announced', 'evicted', 'worker'] as const)[Math.floor(roll() * 3)]!;
        try { ({ evicted } = lineage.withdraw({ kind: 'asset', project, digest: ONE.digest, withdrawn: true })); } catch (e) { assert.equal((e as Error).message, 'interrupted'); }
        evicted?.catch(() => {});
        // The next ones start before the old ones are gone, which saves the wait.
        if (way === 'restart') { next = programs(); ended = p.close(); }
      });
      const allowed = way === 'restart' ? [...CASES.refusals, ...CASES.whenProgramsStop] : CASES.refusals;
      assert.ok(got.refused !== null && allowed.includes(got.refused), `${got.step}: ${got.refused}`);
      // At the first check after the withdrawal, and not only at a later one that would catch it too.
      assert.deepEqual([got.step, way === 'restart' ? null : got.refused], [CASES.stops[barrier][0], way === 'restart' ? null : CASES.stops[barrier][1]]);
      // The withdrawal comes before the next release, so nothing more has left.
      assert.deepEqual(Object.keys(got.out), given, 'given out after the withdrawal');
      if (way === 'restart') {
        lineage.close();
        plan = null;
        p = await next!;
        next = null;
        lineage = Lineage.open(path, options);
        const old = chain;
        chain = new Chain(p, rights, sources, lineage); chain.made.push(...old.made); second = new Chain(p, other, sources, lineage);
        // Even if the authority says yes again, the journal alone knows better.
        rights.forgetful(ONE.digest);
        assert.deepEqual(chain.made.filter((o) => o.from.includes(ONE.digest) && chain.live(o)), [], 'the journal alone');
        rights.withdraw(ONE.digest);
      } else await evicted;
      // Of all that was made, exactly what rests on the other file alone is left, and nothing after a new epoch.
      const before = [...chain.made], left = before.filter((o) => chain.live(o)), hurt = before.filter((o) => o.from.includes(ONE.digest));
      // Taken away during the projection, nothing of it was ever noted.
      assert.equal(hurt.length > 0, barrier !== 'projection');
      assert.deepEqual(left, before.filter((o) => !hurt.includes(o) && way !== 'epoch'));
      // Every worker was told of every projection and search that held it, and the Python worker has let go.
      await lineage.settle();
      assert.equal(lineage.pending, 0);
      for (const o of hurt.filter((x) => x.stage === 'projection' || x.stage === 'search')) {
        assert.ok(chain.forgotten.has(`${o.stage}/${o.id}`), `${o.stage} was not to be forgotten`);
      }
      // The processes that held the vectors are gone.
      await ended;
      if (hurt.some((o) => o.stage === 'projection')) for (const pid of old.embedding(project)) assert.throws(() => process.kill(pid, 0), 'an embedding worker still runs');
      // Nobody is asked on the strength of a result that has ended.
      for (const o of hurt.filter((x) => x.stage === 'result')) assert.deepEqual([chain.routed(o).outcome, (chain.routed(o) as { reason?: string }).reason], ['person', 'insufficient-evidence']);
      if (barrier !== 'projection' && way !== 'epoch') assert.equal(left.filter((o) => o.stage === 'chunk').length > 0, true, 'the other file stays');
      // What is asked now is answered as if the file had never been there.
      const again = await chain.run();
      assert.deepEqual(again, control);
      clean(again);
      assert.deepEqual(hurt.filter((o) => chain.live(o)), [], 'nothing old came back');
      // The other project loses nothing. A new epoch ends all but what was noted.
      assert.deepEqual(theirs.filter((o) => second.live(o) !== (way !== 'epoch' || o.stage === 'memory')), [], 'the other project');
      lineage.close();
      if (backup) {
        rights.forgetful(ONE.digest);
        writeFileSync(path, backup);
        assert.throws(() => Lineage.open(path, options), { code: 'lineage-checkpoint-mismatch' });
      }
    });
  } finally { await Promise.all([p.close(), apart.close()]); }
};
