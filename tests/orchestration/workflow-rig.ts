// From an issue to a verified patch and a note, on a synthetic repository. The models are scripted; retrieval, the sandbox and the memory are the real ones.
import { ask, exactSources } from '../../src/assistant/index.ts';
import type { InferencePort } from '../../src/assistant/index.ts';
import { systemClock } from '../../src/core/clock.ts';
import { openIndex, retrievalSymbols } from '../../src/index/index.ts';
import type { Issue, Plan, Ports } from '../../src/orchestration/index.ts';
import { git } from '../../src/product/git.ts';
import { buildInventory, GitObjectReader } from '../../src/product/index.ts';
import { FIXED, shop, SRC, TEST } from '../execution/helpers.ts';
import { product } from '../product/support.ts';

export const TEXT = `Why is the result of \`${SRC}#feet\` too small?`;
export const inference: InferencePort = {
  async generate({ prompt }) {
    const { excerpts } = JSON.parse(prompt) as { excerpts: { id: string; path: string; lines: [number, string][] }[] };
    const e = excerpts.find((x) => x.path === SRC)!, [line, quote] = e.lines.find(([, l]) => l.includes('m * 3'))!;
    return { ok: true, output: { kind: 'json', value: { status: 'answered', claims: [{ text: '`feet` multiplies by 3.', citations: [{ excerpt: e.id, startLine: line, endLine: line, quote }] }], contradictions: [], uncertainty: [] } } };
  },
};

export async function rig(over: Partial<Ports> = {}) {
  const s = await shop({ files: { 'package.json': '{}' } });
  const reader = new GitObjectReader(s.repo.dir, s.repo.head);
  const index = await openIndex(reader, (await buildInventory(reader, undefined, product())).inventory, product());
  const scope = { principal: 'agent', project: 'synthetic' };
  const retrieval = exactSources(retrievalSymbols(index).records, { ...scope, mayRead: () => true });
  const issue: Issue = { id: 'units-1', text: TEXT, baseSha: s.repo.head, paths: [SRC], tests: [TEST], component: 'lens/units' };
  const plan: Plan = { approach: 'Divide by the length of a foot.', cites: ['E1'], testPatch: s.testPatch, expectedFailures: ['one foot'] };
  const seen = { rejected: [] as (readonly string[])[], submitted: 0 };
  const ports: Ports = {
    routingScope: { issueId: issue.id, baseSha: issue.baseSha, operation: 'propose-patch', environment: 'synthetic-worktree', paths: [...issue.paths, ...issue.tests] },
    clock: systemClock, stopped: () => false, vouched: () => [], authorize: () => ({ granted: true, writer: 'agent-geometry-1', reason: 'rehearsal' }),
    ask: async (question) => ({ value: await ask({ index, retrieval, inference }, { ...scope, productSha: s.repo.head, question }), spent: { inputTokens: 10, outputTokens: 5 } }),
    recall: () => ({ status: 'insufficient-evidence' }), research: () => [],
    plan: async () => ({ value: plan, spent: { inputTokens: 100, outputTokens: 20 } }),
    repair: async ({ rejected }) => { seen.rejected.push(rejected); return { value: s.fix(FIXED), spent: { inputTokens: 200, outputTokens: 30 } }; },
    engineering: { issued: (d) => s.engineering.issued(d), submit: (w) => { seen.submitted++; return s.engineering.submit(s.submission(w)); } }, ...over,
  };
  return { ...s, issue, plan, ports, seen };
}
/** What a person does by hand: commits exactly this patch. */
export function commit(dir: string, base: string, tree: string) {
  const env = Object.fromEntries(['AUTHOR', 'COMMITTER'].flatMap((r) => [[`GIT_${r}_NAME`, 'Owner'], [`GIT_${r}_EMAIL`, 'owner@example.invalid']]));
  return git(dir, ['commit-tree', tree, '-p', base, '-m', 'repair'], { env }).stdout.toString().trim();
}
