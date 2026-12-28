// The Python rules in ml/ against the product's own code at the pin. The two
// were written apart, so an error in either one shows here.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { productSkip, productTree } from '../evaluation/product-tree.ts';

const FIXTURE = process.env['SCENO_ML_FIXTURE'] ?? new URL('../../contracts/ml/scene-cue/fixture.v2.json', import.meta.url).pathname;
const skip = productSkip(true);

/** Rules that only this repository has. The product cannot read them. */
const OURS = ['sightline', 'hidden', 'inside-zone', 'outside-zone', 'cue-gap'];

/** Runs inside a private copy of the product. Prints what the product says about each candidate. */
const PROBE = `
import { readFileSync } from "node:fs";
import "./shared/lens/film/schema"; import "./shared/lens/stage/schema";
import { applyOps, operationSchema, sceneSchema, validateScene } from "./shared/scene";
import { checkExample, constraintFailures, constraintSchema } from "./shared/corpus/example";
import { splitOf } from "./shared/corpus/corpus";
import { candidateId, features, referenceScore } from "./shared/ranker/spec";
const { rows, seed, families, ours } = JSON.parse(readFileSync(process.argv[2]!, "utf8"));
const out: unknown[] = [];
(async () => {
  for (const { sample } of rows) {
    const { revision, id, ...rest } = sample.scene;
    const scene = sceneSchema.parse({ ...rest, id, revision, projectId: "p", title: "t", settings: {}, objects: rest.objects.map((o: object) => ({ ...o, provenance: "exact" })) });
    const recipe = { discipline: scene.discipline, bounds: scene.bounds, objects: rest.objects };
    const theirs = sample.constraints.filter((c: { kind: string }) => !ours.includes(c.kind));
    const constraints = theirs.map((c: unknown) => constraintSchema.parse(c));
    const candidates: Record<string, unknown> = {};
    for (const c of sample.candidates) {
      const ops = c.ops.map((o: unknown) => operationSchema.parse(o));
      let codes: string[];
      try { const next = applyOps(scene, ops); codes = [...validateScene(next).map((v) => v.code), ...constraintFailures(next as never, constraints).map((f) => f.kind)]; }
      catch (e) { codes = ((e as { violations?: { code: string }[] }).violations ?? [{ code: "refused" }]).map((v) => v.code); }
      const f = features({ recipe, constraints } as never, ops);
      candidates[c.id] = { id: await candidateId(ops), codes: codes.sort(), features: Object.values(f), names: Object.keys(f), score: referenceScore(f) };
    }
    const example = checkExample({ schema: "scenographist.experiential-example/v1", id: sample.id, familyId: sample.family, domain: "exhibit", brief: sample.brief, synthetic: true,
      privacy: { client: false }, references: [], measurements: [], revisions: [{ id: "r0", parent: null, recipe }], constraints: theirs, time: [], edits: [], outcomes: [], reviews: [], checks: [] });
    out.push({ id: sample.id, problems: example.problems, candidates });
  }
  const splits = Object.fromEntries(await Promise.all(families.map(async (f: string) => [f, await splitOf(f, seed)])));
  process.stdout.write(JSON.stringify({ out, splits }));
})();
`;

interface Row { sample: { id: string; family: string; candidates: { id: string; ops: unknown[]; cues: object }[] }; labels: { candidates: Record<string, { feasible: boolean; witnesses: { code: string }[] }> }; productFeatures: Record<string, number[]> }
interface Answer { id: string; problems: string[]; candidates: Record<string, { id: string; codes: string[]; features: number[]; names: string[]; score: number }> }

test('the product agrees with the Python rules on ids, checks, features and splits', { skip }, () => {
  const fixture = JSON.parse(readFileSync(FIXTURE, 'utf8')) as { rows: Row[]; featureNames: { product: string[] } };
  const manifest = JSON.parse(readFileSync(new URL('../../contracts/ml/scene-cue/manifest.v2.json', import.meta.url), 'utf8')) as { seed: string; entries: { family: string; split: string }[] };
  const splits = new Map(manifest.entries.map((e) => [e.family, e.split]));
  const { dir, dispose } = productTree();
  try {
    writeFileSync(join(dir, 'probe.ts'), PROBE);
    writeFileSync(join(dir, 'rows.json'), JSON.stringify({ rows: fixture.rows, seed: manifest.seed, ours: OURS, families: [...splits.keys()] }));
    const run = spawnSync(process.execPath, [join(dir, 'node_modules/tsx/dist/cli.mjs'), 'probe.ts', 'rows.json'], { cwd: dir, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    assert.equal(run.status, 0, run.stderr.slice(0, 2000));
    const { out: answers, splits: theirs } = JSON.parse(run.stdout) as { out: Answer[]; splits: Record<string, string> };
    assert.deepEqual(theirs, Object.fromEntries(splits));
    assert.equal(answers.length, fixture.rows.length);
    let compared = 0;
    for (const [i, a] of answers.entries()) {
      const { sample, labels, productFeatures } = fixture.rows[i]!;
      assert.deepEqual(a.problems, [], `${sample.id}: the product takes the scene as an example`);
      for (const c of sample.candidates) {
        const p = a.candidates[c.id]!, own = labels.candidates[c.id]!, where = `${sample.id} ${c.id}`;
        assert.deepEqual(p.names, fixture.featureNames.product);
        if (c.id.startsWith('cand-')) assert.equal(p.id, c.id, where);
        // Cue times are not scene operations, so the product's scene code cannot judge them.
        assert.deepEqual(own.witnesses.map((w) => w.code).filter((k) => !k.startsWith('cue-') && !OURS.includes(k)).sort(), p.codes, where);
        const mine = productFeatures[c.id]!;
        assert.ok(p.features.length === mine.length && p.features.every((v, k) => Math.abs(v - mine[k]!) < 1e-9), `${where}: ${p.features} and ${mine}`);
        compared++;
      }
    }
    assert.ok(compared >= 140, `${compared} candidates compared`);
  } finally { dispose(); }
});
