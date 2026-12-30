import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { projectKnowledge, type KnowledgeUse, type Standing } from '../../../src/research/project-knowledge.ts';
import { project, ProjectionGate, projectionSummary, type ProjectOptions } from '../../../src/research/projection.ts';

interface Pair {
  item: { id: string; version: number; revision: number; decision: { intent: { role: string; metres: number } } };
  citation: { digest: string };
}
interface Answer {
  projectId: string;
  use: KnowledgeUse;
  search: { results: Pair[]; more: boolean; conflicts: { evidence: string[]; axis: string; valuesMetres: number[]; outputs: string[] }[] };
}
type Resolution = Standing & { state: 'resolved' | 'disputed'; axis: 'width'; metres: number };
const frozen = JSON.parse(readFileSync(new URL('../../../contracts/research/product-evidence.v1.json', import.meta.url), 'utf8')).search as Answer;
const now = Date.parse('2026-12-29T00:00:00Z');
const dimension = frozen.search.results.find(({ item }) => item.decision.intent.role === 'dimension')!;
const other = frozen.search.results.find(({ item }) => item.id !== dimension.item.id)!;
const standing = ({ item, citation }: Pair): Standing => ({ version: item.version, revision: item.revision, digest: citation.digest, until: null });
const resolved: Resolution = { ...standing(dimension), state: 'resolved', axis: 'width', metres: 4.2 };

function plan(answer: Answer, status: () => Resolution | null = () => null) {
  const knowledge = projectKnowledge(answer, {
    project: frozen.projectId, use: frozen.use, classification: ['confidential'], clock: () => now,
    port: { standing: (id, evidence) => id === frozen.projectId ? standing(frozen.search.results.find(({ item }) => item.id === evidence)!) : null },
    planning: { dimensionStatus: status },
  });
  const options: ProjectOptions = {
    project: answer.projectId, principal: 'fixture', use: 'cite', fixture: true, clock: () => now,
    admission: { epoch: () => 1, check: () => ({ granted: true, epoch: 1, reason: 'checked' }) },
    policy: { decide: () => ({ allow: true, reason: 'fixture' }) },
    records: knowledge.records(() => ({ uses: ['cite'], expiresAt: now + 60_000 })),
  };
  return { ...project(knowledge.candidates, options), options };
}

const externallyVisible = (result: ReturnType<typeof plan>) => ({ items: result.projection.items, receipt: projectionSummary(result.outcomes) });

test('a filtered or incomplete page without structured resolution can supply no size', () => {
  const answer = structuredClone(frozen);
  answer.search.more = true;
  const noSize = structuredClone(answer);
  noSize.search.results = [other];
  const expected = externallyVisible(plan(noSize));
  assert.deepEqual(externallyVisible(plan(answer)), expected);
  assert.deepEqual(externallyVisible(plan(answer, () => ({ ...resolved, state: 'disputed' }))), expected);
  assert.deepEqual(externallyVisible(plan(answer, () => ({ ...resolved, revision: resolved.revision + 1 }))), expected);
  assert.deepEqual(externallyVisible(plan(answer, () => ({ ...resolved, metres: 4.3 }))), expected);
  assert.deepEqual(externallyVisible(plan(answer, () => { throw new Error('unavailable'); })), expected);
  assert.throws(() => plan({ ...answer, projectId: 'other-project' }), /knowledge-scope/);
});

test('a visible dispute wins and reveals neither the other ID nor its value', () => {
  const answer = structuredClone(frozen);
  answer.search.conflicts = [{ evidence: [dimension.item.id, 'evd-owner-only'], axis: 'width', valuesMetres: [4.2, 4.3], outputs: ['opening'] }];
  const noSize = structuredClone(frozen);
  noSize.search.results = [other];
  const output = externallyVisible(plan(answer, () => resolved));
  assert.deepEqual(output, externallyVisible(plan(noSize)));
  assert.doesNotMatch(JSON.stringify(output), /evd-owner-only|4\.3|4200/);
});

test('current resolution preserves the reading and is checked again before release', () => {
  let status: Resolution | null = resolved;
  const { projection, options } = plan(frozen, () => status);
  assert.ok(projection.items.some((item) => item.text.includes('4.2 m (4200 in the drawing')));
  assert.ok(projection.items.every((item) => item.verification === 'unverified'));
  const gate = new ProjectionGate({ admission: options.admission, clock: () => now, drop: () => {} });
  gate.send(projection, () => 0);
  status = { ...resolved, state: 'disputed' };
  assert.equal(gate.live(projection.digest), false);
  assert.doesNotMatch(JSON.stringify(externallyVisible(plan(frozen, () => status))), /4200/);
  status = resolved;
  assert.equal(gate.live(projection.digest), false);
  assert.ok(plan(frozen, () => status).projection.items.some((item) => item.text.includes('4.2 m')));
});
