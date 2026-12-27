/**
 * One record of every issue, criterion by criterion, and the two pages written from it (#1).
 *   node bin/run.mjs scripts/issue-record.ts write          writes docs/completion-matrix.md and docs/closure-packets.md
 *   node bin/run.mjs scripts/issue-record.ts check          says what does not fit together, and whether the pages are current
 *   node bin/run.mjs scripts/issue-record.ts export         reads the open and closed issues and pull requests with `gh`. Needs a network
 * What GitHub says goes into `export`, people write `items`. Text from GitHub is only ever copied, never run.
 * It closes no issue and changes no stage.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const sha = z.string().regex(/^[0-9a-f]{40}$/), number = z.number().int().positive();
/** main: met on main. pull: met in an open pull request. partly and waits: not met, and the blocker says why. missing: still to be written. */
const Criterion = z.strictObject({ text: z.string().min(1), state: z.enum(['main', 'pull', 'partly', 'waits', 'missing']) });
const Item = z.strictObject({
  number, name: z.string(), session: z.string().regex(/^0[1-6]$/), criteria: z.array(Criterion).min(1), source: z.string(), tests: z.array(z.string()), onMain: z.string().nullable(), pulls: z.array(number),
  agentReview: z.string(), /** Where a person's review is recorded. */ personReview: z.string().nullable(), /** How it was closed while no review by a person is on record. */ closedWith: z.string().min(1).optional(), blocker: z.strictObject({ kind: z.enum(['owner', 'rights', 'hardware', 'external']), text: z.string().min(1) }).nullable(), note: z.string().default(''),
});
const Pull = z.strictObject({ number, title: z.string(), head: sha, base: z.string(), branch: z.string(), checks: z.enum(['passed', 'failed', 'waiting', 'cancelled', 'none']) });
export const Record_ = z.strictObject({
  schema: z.literal('scenographist-model.issue-record/v1'),
  export: z.strictObject({ at: z.string(), main: sha, issues: z.array(z.strictObject({ number, title: z.string(), state: z.enum(['open', 'closed']) })), pulls: z.array(Pull) }),
  /** What was tested: main with the product, and all branches together (#287). Results of the second never count as results of main. */
  tested: z.strictObject({
    main: z.strictObject({ commit: sha, product: sha, result: z.string(), /** Issues whose own tests fail there, and the pull request that repairs them. */ failing: z.array(z.strictObject({ issue: number, pull: number, test: z.string() })) }),
    stack: z.strictObject({ commit: sha, verdict: z.enum(['complete', 'incomplete', 'conflict', 'failed']), text: z.string(), heads: z.array(z.strictObject({ pull: number, head: sha })) }),
  }),
  stages: z.string(), items: z.array(Item),
  epics: z.array(z.strictObject({ number, name: z.string(), children: z.array(number), own: z.string() })),
  outside: z.array(z.strictObject({ issue: z.string(), text: z.string() })), owner: z.array(z.string()),
});
export type IssueRecord = z.infer<typeof Record_>;
export type IssueItem = IssueRecord['items'][number];

export const STATES = ['Completed and independently verified', 'Implemented and tested', 'Implemented but unreviewed', 'Awaiting integration', 'CI failing', 'Implementation incomplete', 'Blocked by owner decision', 'Blocked by rights', 'Blocked by hardware or artifacts', 'Blocked by people or a service'] as const;
export type State = (typeof STATES)[number];
const BLOCKED = { owner: 'Blocked by owner decision', rights: 'Blocked by rights', hardware: 'Blocked by hardware or artifacts', external: 'Blocked by people or a service' } as const;

const isClosed = (i: IssueItem, r: IssueRecord) => r.export.issues.some((x) => x.number === i.number && x.state === 'closed');
/** Nobody types a state: it follows from the criteria, the checks and the review. A closed issue without a review by a person is not verified. */
export function stateOf(i: IssueItem, r: IssueRecord): State {
  const on = (s: IssueItem['criteria'][number]['state']) => i.criteria.some((c) => c.state === s), closed = isClosed(i, r), pulls = r.export.pulls.filter((p) => i.pulls.includes(p.number));
  if (closed && i.personReview) return 'Completed and independently verified';
  if (on('missing')) return 'Implementation incomplete';
  if (r.tested.main.failing.some((f) => f.issue === i.number) || pulls.some((p) => p.checks === 'failed')) return 'CI failing';
  if (i.blocker) return BLOCKED[i.blocker.kind];
  if (on('pull')) return 'Awaiting integration';
  return i.personReview ? 'Implemented and tested' : 'Implemented but unreviewed';
}
/** The same words for one criterion. What is met on main stays unreviewed until a person has looked at it, also while the issue waits for something else. */
export function criterionState(c: IssueItem['criteria'][number], i: IssueItem, r: IssueRecord): State {
  if (c.state === 'missing') return 'Implementation incomplete';
  if (c.state === 'pull') return 'Awaiting integration';
  if (c.state !== 'main') return i.blocker ? BLOCKED[i.blocker.kind] : 'Implementation incomplete';
  if (!i.personReview) return 'Implemented but unreviewed';
  return isClosed(i, r) ? 'Completed and independently verified' : 'Implemented and tested';
}

export interface Problem { readonly code: string; readonly issue: number; readonly text: string }
export function problems(r: IssueRecord): Problem[] {
  const out: Problem[] = [], add = (code: string, issue: number, text: string) => { out.push({ code, issue, text }); };
  const issues = new Map(r.export.issues.map((i) => [i.number, i])), pulls = new Map(r.export.pulls.map((p) => [p.number, p])), epics = new Set(r.epics.map((e) => e.number)), seen = new Set<number>();
  for (const n of [...r.items.map((i) => i.number), ...epics]) { if (seen.has(n)) add('ISSUE_TWICE', n, 'is in the record twice'); seen.add(n); if (!issues.has(n)) add('ISSUE_UNKNOWN', n, 'is not in the export'); }
  for (const i of issues.values()) if (i.state === 'open' && !seen.has(i.number)) add('ISSUE_MISSING', i.number, 'is open and not in the record');
  const heads = new Map(r.tested.stack.heads.map((h) => [h.pull, h.head]));
  if (r.tested.main.commit !== r.export.main) add('RESULT_OF_ANOTHER_COMMIT', 0, `the tests of main ran at ${r.tested.main.commit}, and main is at ${r.export.main}`);
  for (const i of r.items) {
    const closed = issues.get(i.number)?.state === 'closed', open = i.criteria.filter((c) => c.state === 'partly' || c.state === 'waits');
    if (closed && (open.length || i.criteria.some((c) => c.state !== 'main'))) add('CLOSED_TOO_EARLY', i.number, 'is closed, and a criterion is not met on main');
    if (closed && !i.personReview && !i.closedWith) add('REVIEW_MISSING', i.number, 'is closed, and no review by a person is recorded');
    if (i.closedWith && (!closed || i.personReview)) add('CLOSED_WITH_WRONG', i.number, 'says how it was closed without a review, and it is open or has one');
    if (!closed && open.length && !i.blocker) add('BLOCKER_MISSING', i.number, `nothing says why this is open: ${open[0]!.text}`);
    if (!closed && !open.length && i.blocker) add('BLOCKER_WITHOUT_CRITERION', i.number, 'a blocker, and every criterion is met');
    if (i.criteria.some((c) => c.state === 'pull') && !i.pulls.length) add('PULL_MISSING', i.number, 'a criterion is met in a pull request that the record does not name');
    if (i.criteria.some((c) => c.state === 'main') && !i.onMain) add('COMMIT_MISSING', i.number, 'a criterion is met on main, and no commit is named');
    for (const p of i.pulls) {
      const now = pulls.get(p);
      if (!now) add('PULL_NOT_OPEN', i.number, `pull request ${p} is not open`);
      else if (heads.has(p) && heads.get(p) !== now.head) add('STALE_HEAD', i.number, `pull request ${p} was tested at ${heads.get(p)!.slice(0, 8)} and is at ${now.head.slice(0, 8)}`);
      else if (!heads.has(p)) add('HEAD_NOT_TESTED', i.number, `pull request ${p} is not in the tested stack`);
    }
  }
  for (const e of r.epics) for (const c of e.children) if (!r.items.some((i) => i.number === c)) add('ISSUE_MISSING', c, `is a child of ${e.number} and not in the record`);
  return out;
}

const line = (s: string) => s.replaceAll('|', '\\|').replaceAll('\n', ' '), link = (n: number, kind = 'pull') => `[${n}](https://github.com/Scenographist/model/${kind}/${n})`;
const waiting = (i: IssueItem, s: State) => (s === 'Completed and independently verified' ? `Closed by the owner. [Review](${i.personReview})` : [i.closedWith && `Closed, ${i.closedWith}. No review by a person is on record.`, i.blocker?.text, i.note, !i.closedWith && !i.blocker && !i.note ? 'The review by a person.' : ''].filter(Boolean).join(' '));

export function matrix(r: IssueRecord): string {
  const rows = [...r.items].sort((a, b) => a.number - b.number).map((i) => ({ i, s: stateOf(i, r) })), open = rows.filter(({ i }) => !isClosed(i, r)), unreviewed = rows.filter(({ i }) => i.closedWith).map(({ i }) => link(i.number, 'issues')), stale = problems(r).filter((p) => p.code === 'STALE_HEAD' || p.code === 'HEAD_NOT_TESTED');
  const table = (from: number, to: number) => ['| Issue | Session | State | Criteria met | Pull requests | What is missing |', '| --- | --- | --- | --- | --- | --- |', ...rows.filter(({ i }) => i.number >= from && i.number <= to).map(({ i, s }) => {
    const main = i.criteria.filter((c) => c.state === 'main').length, pull = i.criteria.filter((c) => c.state === 'pull').length;
    return `| ${link(i.number, 'issues')} ${line(i.name)} | ${i.session} | ${s} | ${main ? `${main} on main` : ''}${main && pull ? ', ' : ''}${pull ? `${pull} in pull requests` : ''}${main || pull ? '' : '0'}, of ${i.criteria.length} | ${i.pulls.map((p) => link(p)).join(', ') || '-'} | ${line(waiting(i, s))} |`;
  })].join('\n');
  return `<!-- Written by scripts/issue-record.ts from contracts/program/issues.v1.json. Change that file. -->
# Completion matrix

State of ${r.export.at.slice(0, 16).replace('T', ' ')} UTC, \`main\` at \`${r.export.main.slice(0, 8)}\`. ${open.length} implementation issues and ${r.epics.length} epics are open.${unreviewed.length ? ` Closed, but without a review by a person on record: ${unreviewed.join(', ')}.` : ''}

| State | Issues |
| --- | ---: |
${STATES.map((s) => `| ${s} | ${rows.filter((x) => x.s === s).length} |`).join('\n')}

- **Completed and independently verified:** closed by the owner, with a person's review on record.
- **Implemented and tested:** every criterion is met on \`main\`, and a person has reviewed it. The owner can close it.
- **Implemented but unreviewed:** every criterion is met on \`main\`. A review by an agent does not count.
- **Awaiting integration:** every criterion is met, and at least one only in a pull request.
- **CI failing:** a test fails, on \`main\` or in a pull request.
- **Implementation incomplete:** a criterion still needs code.
- **Blocked:** code alone cannot meet a criterion. The last column says what can.

One row has one state, the one that is hardest to change. The packets give the state of each criterion.

[closure-packets.md](closure-packets.md) has each criterion, the source, the tests and the evidence.

## What was tested

- **Main:** ${r.tested.main.result} Commit \`${r.tested.main.commit}\`, product \`${r.tested.main.product}\`.
- **All branches together:** ${r.tested.stack.text} Commit \`${r.tested.stack.commit}\`. This says nothing about \`main\`.
- **Stages:** ${r.stages}
${stale.length ? `- **Moved since that run:** ${[...new Set(stale.map((p) => Number(/pull request (\d+)/.exec(p.text)![1])))].sort((a, b) => a - b).map((n) => link(n)).join(', ')}.\n` : ''}
## Issues of the native programme

${table(213, Infinity)}

## Other issues

${table(1, 212)}

## Epics

An epic closes after its last child and its own exit criteria.

| Epic | Children open | What is missing of its own |
| --- | --- | --- |
${r.epics.map((e) => `| ${link(e.number, 'issues')} ${e.name} | ${e.children.filter((c) => open.some(({ i }) => i.number === c)).length} of ${e.children.length} | ${line(e.own)} |`).join('\n')}

## Waits outside this repository

${r.outside.map((o) => `- ${o.issue}: ${o.text}`).join('\n')}

## Open pull requests

| Pull request | Head | Checks on GitHub | What |
| --- | --- | --- | --- |
${[...r.export.pulls].sort((a, b) => a.number - b.number).map((p) => `| ${link(p.number)} | \`${p.head.slice(0, 8)}\` | ${p.checks} | ${line(p.title)} |`).join('\n')}

## For the owner

${r.owner.map((o) => `- ${o}`).join('\n')}
`;
}

export function packets(r: IssueRecord): string {
  return `<!-- Written by scripts/issue-record.ts from contracts/program/issues.v1.json. Change that file. -->
# Closure packets

One for each implementation issue, at \`main\` \`${r.export.main.slice(0, 8)}\`. The short form is [completion-matrix.md](completion-matrix.md).

Every issue also asks for an independent review by a person. The reviewer checks the criteria, runs the tests, and writes in the issue: the commit, the result and any limit. The state of each criterion was judged by agents.

A test command runs without the product. With \`SCENO_PRODUCT_PATH\` it also runs the parts that need it. For a pull request, run it on that branch.

${[...r.items].sort((a, b) => a.number - b.number).map((i) => {
    const s = stateOf(i, r), node = i.tests.filter((t) => t.endsWith('.ts')), python = i.tests.filter((t) => t.endsWith('.py')).map((t) => t.replace(/^ml\//, '')), rust = [...new Set(i.tests.filter((t) => t.endsWith('.rs')).map((t) => /^native\/crates\/([^/]+)/.exec(t)?.[1]).filter((c) => c !== undefined))];
    const commands = [...(node.length ? [`node bin/run-tests.mjs ${node.join(' ')}`] : []), ...(python.length ? [`cd ml && uv run --locked pytest ${python.join(' ')}`] : []), ...rust.map((c) => `cd native/crates/${c} && cargo test --locked`)];
    const evidence = i.pulls.flatMap((p) => { const h = r.tested.stack.heads.find((x) => x.pull === p); return h ? [`${link(p)} at \`${h.head.slice(0, 8)}\``] : []; });
    return `### ${link(i.number, 'issues')} ${i.name}

State: **${s}.** ${waiting(i, s)}

${i.criteria.map((c) => `- **${criterionState(c, i, r)}**${c.state === 'partly' ? ', met in part' : ''}: ${c.text.replaceAll('\n', ' ')}`).join('\n')}

| | |
| --- | --- |
| Source | ${line(i.source)} |
| On main in | ${i.onMain ? `\`${i.onMain}\`` : '-'} |
| Pull requests | ${i.pulls.map((p) => link(p)).join(', ') || '-'} |
| Tests | ${commands.map((c) => `\`${line(c)}\``).join('<br>') || '-'} |
| Tested with all branches | ${evidence.join(', ') || '-'} |
| Agent review | ${line(i.agentReview) || '-'} |
| Review by a person | ${i.personReview ? `[on record](${i.personReview})` : 'none on record'} |`;
  }).join('\n\n')}
`;
}

/** Only numbers, titles, states and commits. No text of an issue comes in. */
function fetchExport(): IssueRecord['export'] {
  const gh = (path: string): unknown[] => { const out: unknown[] = []; for (let page = 1; ; page++) { const r = spawnSync('gh', ['api', '-X', 'GET', `repos/Scenographist/model/${path}`, '-f', 'per_page=100', '-f', `page=${page}`], { encoding: 'utf8', maxBuffer: 2 ** 28 }); if (r.status !== 0) throw new Error(r.stderr); const v = JSON.parse(r.stdout) as unknown[] | { check_runs: unknown[] }, rows = Array.isArray(v) ? v : v.check_runs; out.push(...rows); if (rows.length < 100) return out; } };
  const main = (gh('commits?sha=main').at(0) as { sha: string }).sha;
  const issues = (gh('issues?state=all') as { number: number; title: string; state: 'open' | 'closed'; pull_request?: unknown }[]).filter((i) => !i.pull_request).map((i) => ({ number: i.number, title: i.title, state: i.state })).sort((a, b) => a.number - b.number);
  const pulls = (gh('pulls?state=open') as { number: number; title: string; head: { sha: string; ref: string }; base: { ref: string } }[]).sort((a, b) => a.number - b.number).map((p) => {
    const runs = gh(`commits/${p.head.sha}/check-runs`) as { status: string; conclusion: string | null }[], some = (...c: string[]) => runs.some((r) => c.includes(r.conclusion ?? ''));
    const checks = !runs.length ? 'none' as const : some('failure', 'timed_out', 'startup_failure') ? 'failed' as const : runs.some((r) => r.status !== 'completed') ? 'waiting' as const : some('cancelled') ? 'cancelled' as const : 'passed' as const;
    return { number: p.number, title: p.title, head: p.head.sha, base: p.base.ref, branch: p.head.ref, checks };
  });
  return { at: new Date().toISOString(), main, issues, pulls };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const at = (p: string) => fileURLToPath(new URL(`../${p}`, import.meta.url)), file = at('contracts/program/issues.v1.json'), record = Record_.parse(JSON.parse(readFileSync(file, 'utf8')));
  const pages = [['docs/completion-matrix.md', matrix], ['docs/closure-packets.md', packets]] as const, what = process.argv[2];
  if (what === 'export') writeFileSync(file, `${JSON.stringify({ ...record, export: fetchExport() }, null, 1)}\n`);
  else if (what === 'write') for (const [p, f] of pages) writeFileSync(at(p), f(record));
  else if (what !== 'check') { console.error('usage: node bin/run.mjs scripts/issue-record.ts export|write|check'); process.exitCode = 2; }
  if (what === 'check') {
    const found = problems(record), old = pages.filter(([p, f]) => readFileSync(at(p), 'utf8') !== f(record)).map(([p]) => p);
    for (const p of found) console.log(`${p.code} ${p.issue}: ${p.text}`);
    for (const p of old) console.log(`OLD_PAGE ${p}`);
    process.exitCode = found.length || old.length ? 1 : 0;
  }
}
