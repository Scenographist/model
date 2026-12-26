import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { FUNCTIONS, project, qualify, SESSION_DRIVER, tighten } from '../../src/orchestration/index.ts';
import type { PlanQualification, RoutePolicy } from '../../src/orchestration/index.ts';
import { DecisionReader } from '../../src/admission/index.ts';
import { scene, SKIP } from '../admission/helpers.ts';
import { AUDIO_FILE, bench, GEO_FILE, team } from './helpers.ts';

const codes = (q: PlanQualification, id = 'doorway-2'): string[] => q.assignments.find((a) => a.subtaskId === id)!.reasons.map((r) => r.code);

describe('functions', () => {
  it('names 18, and only engineering ones may write', () => {
    assert.equal(new Set(FUNCTIONS.map((f) => f.id)).size, 18);
    for (const f of FUNCTIONS) {
      assert.equal(f.writes.length > 0, f.kind === 'engineering', f.id);
      assert.equal(f.tools.includes('propose_patch'), f.kind === 'engineering', f.id);
      assert.ok(Object.isFrozen(f) && Object.isFrozen(f.tools) && f.metric && f.expertise && f.output);
      assert.ok(f.dependsOn.every((d) => FUNCTIONS.some((g) => g.id === d)));
    }
    assert.equal(SESSION_DRIVER.available, false);
  });

  it('matches docs/roles.md', () => {
    const doc = readFileSync(new URL('../../docs/roles.md', import.meta.url), 'utf8').split('\n## Functions\n')[1]!.split('\n').filter((l) => l.startsWith('| `'));
    assert.equal(doc.length, 18);
    const list = (x: readonly string[]): string => x.join(', ') || '–';
    FUNCTIONS.forEach((f, i) => {
      assert.deepEqual(doc[i]!.slice(2, -2).split(' | '), [`\`${f.id}\`: ${f.expertise}`, list(f.writes), list(f.reviewedBy), list(f.tools), f.modelClass, `${list(f.inputs)}; ${f.context}`, f.output, f.environment, list(f.dependsOn), f.decidedBy, f.metric]);
    });
  });

  it('uses only the tools and domains the product knows', { skip: SKIP }, async () => {
    const { product, roles } = await team();
    const m = await product.load<{ DOMAINS: string[]; TOOLS: object; FORBIDDEN_ACTIONS: string[] }>('scripts/intelligence/specialists.mjs');
    for (const f of FUNCTIONS) {
      assert.ok([...f.writes, ...f.reviewedBy].every((d) => m.DOMAINS.includes(d)));
      assert.ok(f.tools.every((t) => Object.hasOwn(m.TOOLS, t) && !m.FORBIDDEN_ACTIONS.includes(t)));
    }
    assert.equal(roles.roles.length, 9);
  });
});

describe('qualification', { skip: SKIP }, () => {
  it('assigns a measured role, with its lowest score and every reviewer', async () => {
    const b = await bench();
    const q = qualify(b.api, b.authority, b.input());
    const [audio, geometry] = [q.assignments.find((a) => a.subtaskId === 'doorway-1')!, q.assignments.find((a) => a.subtaskId === 'doorway-2')!];
    assert.deepEqual([geometry.outcome, geometry.roleId, geometry.reviewers], ['assigned', 'geometry', ['cad']]);
    assert.ok(Math.abs(geometry.lowerBound! - b.api.wilsonLower(45, 50)) < 1e-6);
    assert.deepEqual([audio.roleId, audio.reviewers], ['audio', ['frontend', 'interop']], 'cue reasoning adds a frontend review');
    assert.deepEqual([q.mode, q.l3.met], ['rehearsal', false]);
    assert.deepEqual(q, qualify(b.api, b.authority, b.input()), 'deterministic');
  });

  it('refuses broken documents and an unknown mode', async () => {
    const b = await bench();
    const broken = { ...b.roles, roles: b.roles.roles.map((r, i) => (i ? r : { ...r, tools: { ...r.tools, shell: { maxSeconds: 1 } } })) } as typeof b.roles;
    b.authority.roles.add(b.api.digest(broken));
    assert.throws(() => qualify(b.api, b.authority, b.input({ roles: broken })), { code: 'invalid-team-documents' });
    assert.throws(() => qualify(b.api, b.authority, b.input({ mode: 'test' as never, model: { ...b.model, id: 'other' } })), { code: 'invalid-mode' });
  });

  it('abstains on too few, weak, contaminated, self-scored or missing trials', async () => {
    const b = await bench();
    const run = (change: Parameters<typeof b.scored>[0], taskClass = 'routine', policy?: Partial<RoutePolicy>) => {
      const plan = { ...b.plan, subtasks: b.plan.subtasks.map((s) => ({ ...s, taskClass })) };
      return codes(qualify(b.api, b.authority, b.input({ plan, evaluations: b.scored((e) => { if (e.roleId === 'geometry') change(e); }), ...(policy ? { policy } : {}) })));
    };
    assert.deepEqual(run((e) => { e.trials = 19; e.passes = 19; e.interventions = 0; }), ['too-few-trials']);
    assert.deepEqual(run((e) => { e.trials = 20; e.passes = 20; e.interventions = 0; }), []);
    // 40 of 50 meets the 0.80 cross-file rate, but its lower bound is about 0.67.
    assert.deepEqual(run((e) => { e.taskClass = 'cross-file'; e.passes = 40; }, 'cross-file'), ['below-threshold']);
    assert.ok(b.api.wilsonLower(40, 50) < 0.7);
    assert.deepEqual(run((e) => { e.passes = 44; }), ['below-class-bar']);
    assert.deepEqual(run((e) => { e.contamination = 'suspected'; }), ['contaminated']);
    assert.deepEqual(run((e) => { e.scorerId = e.producedBy; }), ['self-scored']);
    assert.deepEqual(run((e) => { e.roleVersion = 2; }), ['stale-evaluation']);
    assert.deepEqual(run(() => {}, 'numerical'), ['unmeasured-class']);
    assert.deepEqual(run(() => {}, 'routine', { maxInterventionRate: 0.05 }), ['too-many-interventions']);
  });

  it('takes the worst run and refuses mixed budgets and near ties', async () => {
    const b = await bench();
    const good = b.evaluations.results.find((e) => e.roleId === 'geometry')!;
    const again = (over: object) => b.scored(() => {}, [{ ...good, runDigest: 'a'.repeat(64), ...over }]);
    assert.deepEqual(codes(qualify(b.api, b.authority, b.input({ evaluations: again({ passes: 50 }) }))), []);
    assert.deepEqual(codes(qualify(b.api, b.authority, b.input({ evaluations: again({ passes: 30 }) }))), ['below-threshold']);
    assert.deepEqual(codes(qualify(b.api, b.authority, b.input({ evaluations: again({ budget: { ...good.budget, maxToolCalls: 40 } }) }))), ['budget-mismatch']);

    const roles = structuredClone(b.roles) as unknown as { roles: { id: string; owns: string[]; tools: { propose_patch: { paths: string[] } } }[] };
    const cad = roles.roles.find((r) => r.id === 'cad')!;
    cad.owns.push(GEO_FILE);
    cad.tools.propose_patch.paths.push(GEO_FILE);
    b.authority.roles.add(b.api.digest(roles));
    const plan = b.api.decompose({ schema: b.api.TASK_SCHEMA, id: 'doorway', baseSha: b.repo.head, taskClass: 'routine', domains: [], paths: [GEO_FILE], actions: ['propose_patch'] }, roles as never);
    const tie = (passes: number) => qualify(b.api, b.authority, b.input({ plan, roles: roles as never, functions: { 'doorway-1': 'geometry' }, evaluations: b.scored((e) => { if (e.roleId === 'cad') e.passes = passes; }) }));
    assert.deepEqual(codes(tie(45), 'doorway-1'), ['ambiguous']);
    assert.equal(tie(30).assignments[0]!.roleId, 'geometry');
  });

  it('abstains for a model nobody authorized or measured', async () => {
    const b = await bench();
    const real = { id: 'some-model', digest: 'd'.repeat(64), generation: 'g1' };
    const evaluations = b.scored((e) => { if (e.roleId === 'geometry') e.model = real; });
    const live = (model = real) => qualify(b.api, b.authority, b.input({ mode: 'live', model, evaluations }));
    assert.deepEqual(codes(live()), ['model-not-authorized']);
    // The real authority has no model subject, so it refuses too.
    const f = await scene();
    const reader = new DecisionReader(f.options);
    b.authority.authorizeModel = () => reader.check({ kind: 'model-artifact', subjectDigest: real.digest, scope: f.scope() } as never);
    assert.deepEqual(codes(live()), ['model-not-authorized']);
    assert.ok(live().l3.reasons.some((r) => r.code === 'model-not-authorized' && r.detail === 'unsupported-subject'));
    b.authority.authorizeModel = () => ({ granted: true, reason: 'test' });
    assert.deepEqual(codes(live()), []);
    assert.deepEqual(codes(live(), 'doorway-1'), ['unmeasured'], 'the synthetic scores of another model do not count');
    assert.deepEqual(codes(live({ ...real, generation: 'g2' })), ['unmeasured']);
    assert.equal(live().l3.met, false, 'no intervention limit is set');
    assert.ok(live().l3.reasons.some((r) => r.code === 'intervention-limit-unset'));
    assert.throws(() => qualify(b.api, b.authority, b.input({ mode: 'live' })), { code: 'mode-mismatch' });
    assert.throws(() => qualify(b.api, b.authority, b.input({ model: real, evaluations })), { code: 'mode-mismatch' });
  });

  it('refuses documents nobody accepted, looser policy, and another budget', async () => {
    const b = await bench();
    assert.throws(() => qualify(b.api, b.authority, b.input({ roles: { ...b.roles, version: 9 } })), { code: 'untrusted-roles' });
    assert.throws(() => qualify(b.api, b.authority, b.input({ evaluations: { ...b.evaluations, results: b.evaluations.results.slice(1) } })), { code: 'untrusted-evaluations' });
    for (const policy of [{ minTrials: 19 }, { minLowerBound: 0.69 }, { tieMargin: 0 }, { z: 1 }, { classBars: { security: 0.9 } }, { minTrials: Number.NaN }]) assert.throws(() => tighten(b.api, policy), { code: 'policy-loosened' });
    assert.throws(() => tighten(b.api, { surprise: 1 } as never), { code: 'invalid-policy' });
    assert.equal(tighten(b.api, { minTrials: 30 }).minTrials, 30);
    assert.deepEqual(codes(qualify(b.api, b.authority, b.input({ budget: { ...b.budget, maxToolCalls: 21 } }))), ['budget-not-measured']);
  });

  it('gives no function more than its own list', async () => {
    const b = await bench();
    const as = (f: string) => codes(qualify(b.api, b.authority, b.input({ functions: { 'doorway-1': 'cue-reasoning', 'doorway-2': f } })));
    assert.deepEqual(as('independent-review'), ['outside-function', 'outside-function']);
    assert.deepEqual(as('viewport'), ['outside-function']);
    assert.deepEqual(as('super-writer'), ['unknown-function']);
    assert.deepEqual(as('constructor'), ['unknown-function']);
    const plan = { ...b.plan, subtasks: b.plan.subtasks.map((s) => ({ ...s, actions: [...s.actions, 'merge'] })) };
    assert.ok(codes(qualify(b.api, b.authority, b.input({ plan }))).includes('forbidden-action'));
  });

  it('refuses overlapping paths, shared branches and cycles, and orders the rest the same way every time', async () => {
    const b = await bench();
    const [one, two] = b.plan.subtasks as [typeof b.plan.subtasks[0], typeof b.plan.subtasks[0]];
    const run = (...subtasks: (typeof one)[]) => qualify(b.api, b.authority, b.input({ plan: { ...b.plan, subtasks } }));
    const refused = (code: string, ...subtasks: (typeof one)[]) => assert.throws(() => run(...subtasks), (e: { code: string; problems: string[] }) => e.code === 'invalid-plan' && e.problems.includes(code));
    refused('overlapping-paths', one, { ...two, paths: one.paths });
    refused('overlapping-paths', one, { ...two, paths: ['Shared/Sound/portal.ts'] });
    refused('shared-branch', one, { ...two, branch: one.branch });
    refused('cyclic-dependency', { ...one, dependsOn: [two.id] }, { ...two, dependsOn: [one.id] });
    assert.deepEqual(run({ ...one, dependsOn: [two.id] }, two).order, ['doorway-2', 'doorway-1']);
    assert.deepEqual([run(one, two).order, run(two, one).order], [['doorway-1', 'doorway-2'], ['doorway-1', 'doorway-2']]);
  });

  it('sends unowned paths to a person', async () => {
    const b = await bench();
    const plan = b.api.decompose({ schema: b.api.TASK_SCHEMA, id: 'doorway', baseSha: b.repo.head, taskClass: 'routine', domains: [], paths: ['README.md', GEO_FILE], actions: ['propose_patch'] }, b.roles);
    const { forHumans } = b.register({ plan, functions: { 'doorway-1': 'geometry', 'doorway-2': 'geometry' } });
    assert.deepEqual(forHumans.map((a) => [a.outcome, a.reasons[0]?.code]), [['human', 'unowned-path']]);
  });
});

describe('projections', { skip: SKIP }, () => {
  it('shows a commit, never a worktree', async () => {
    const b = await bench();
    const p = project(b.repo.dir, b.repo.head, [GEO_FILE, AUDIO_FILE]);
    assert.deepEqual(p.files.map((f) => f.path), [AUDIO_FILE, GEO_FILE]);
    assert.ok(Object.isFrozen(p.files[0]));
    assert.equal(project(b.repo.dir, b.repo.head, [AUDIO_FILE, GEO_FILE]).digest, p.digest);
    for (const paths of [['shared'], ['missing.ts']]) assert.throws(() => project(b.repo.dir, b.repo.head, paths), { code: 'not-a-file' });
    for (const paths of [['../x'], ['shared/*.ts'], [], [GEO_FILE, GEO_FILE]]) assert.throws(() => project(b.repo.dir, b.repo.head, paths), { code: 'invalid-projection' });
    assert.throws(() => project(b.repo.dir, 'main', [GEO_FILE]), { code: 'invalid-projection' });
  });
});
