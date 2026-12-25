import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { compileCatalog, type Fragment, loadFragments, loadReviewed, operation, operationId, pair, request, reviewedAs } from '../../../../src/cloudflare/architecture/catalog/index.ts';
import { currentFiles, HANDBOOK_DIR, outOfDate } from '../../../../src/cloudflare/handbook/reference/generate.ts';
import { checkExamples, drift, handbookFiles, handbookIndex, handbookMarkdown, loadFamilies, readFamilies, walkthrough } from '../../../../src/cloudflare/handbook/reference/index.ts';
import { block, code, text } from '../../../../src/cloudflare/handbook/reference/markdown.ts';

const seeds = await loadFragments({ seedsOnly: true }), reviewed = loadReviewed({ seedsOnly: true }), families = loadFamilies();
const LIST = 'inventory.list/zone';
/** The stand-ins with one change, and with records that approve it unless told otherwise. */
function changed(change: (o: any) => void, { approve = true, id = LIST } = {}) {
  const copy = structuredClone(seeds) as any as Fragment[];
  change(copy.flatMap((f) => f.operations).find((o) => operationId(o) === id));
  const records = approve ? compileCatalog(copy, { ungated: true }).operations.map((o) => reviewedAs(o, 'https://github.com/Scenographist/model/pull/1')) : reviewed;
  return compileCatalog(copy, { reviewed: records });
}
const now = compileCatalog(seeds, { reviewed });
const headings = (page: string): string[] => [...page.matchAll(/^### `(.+)`$/gm)].map((m) => m[1]!);

// A fragment that another session adds does not break the tests here. `--check` says that the page has to be made again.
const { covers } = JSON.parse(readFileSync(join(HANDBOOK_DIR, 'index.v1.json'), 'utf8')) as { covers: string }, scope = covers === 'seeds' ? ['--seeds'] : [];
test('the committed handbook is what its fragments generate, in any order', async () => {
  assert.deepEqual(outOfDate(await currentFiles(covers === 'seeds')), []);
  assert.deepEqual(handbookFiles(compileCatalog([...seeds].reverse(), { reviewed: [...reviewed].reverse() }), families, 'seeds'), await currentFiles(true));
});

test('every operation of this checkout is documented exactly once, and only an available one has a request', async () => {
  for (const [fragments, records, covers] of [[seeds, reviewed, 'seeds'], [await loadFragments(), loadReviewed(), 'all']] as const) {
    const catalog = compileCatalog(fragments, { reviewed: records });
    const index = handbookIndex(catalog, families, covers), page = handbookFiles(catalog, families, covers)['handbook.md']!;
    const ids = catalog.operations.map(operationId).sort();
    assert.deepEqual(headings(page).sort(), ids);
    assert.deepEqual(index.operations.map((o) => o.operation), ids);
    const on = index.operations.filter((o) => o.availability === 'offline' && o.exposure === 'tool');
    assert.equal(page.match(/^A request:$/gm)?.length ?? 0, on.length);
    for (const o of index.operations) for (const k of ['inputSchema', 'outputSchema', 'permissions', 'provider', 'paging', 'errors', 'throttling', 'idempotency', 'audit', 'risk', 'approval', 'availability']) assert.ok(k in o, `${o.operation} ${k}`);
    // A tool of the plan that has no fragment is never shown as available.
    for (const p of index.planned) assert.match(page, new RegExp(`\\| \`${p.tool.replace('.', '\\.')}\` \\| planned, not available \\|`));
  }
});

test('one changed permission is detected and named, and is not available before a review', () => {
  const wider = (o: any) => { o.permissions.candidates[0].group = 'Zone Settings Read'; };
  const before = handbookIndex(now, families, 'seeds');
  assert.deepEqual(drift(before, handbookIndex(changed(wider), families, 'seeds')), [`${LIST}: permissions`]);
  const catalog = changed(wider, { approve: false });
  assert.deepEqual(drift(before, handbookIndex(catalog, families, 'seeds')), [`${LIST}: availability`, `${LIST}: permissions`]);
  const page = handbookFiles(catalog, families, 'seeds')['handbook.md']!;
  assert.match(page, /### `inventory\.list\/zone`[\s\S]*?\*\*Not available\*\*: changed since its last review/);
  assert.match(page, /\| `inventory\.list` \| offline, 1 of 2 variants \|/);
  assert.match(page, /\| list zones \| `inventory\.list\/zone` \| no \|/);

  const dir = mkdtempSync(join(tmpdir(), 'handbook-'));
  try {
    const files = handbookFiles(now, families, 'seeds'), next = handbookFiles(changed(wider), families, 'seeds');
    assert.deepEqual(outOfDate(files, dir), ['handbook.md', 'index.v1.json']);
    for (const [f, content] of Object.entries(files)) writeFileSync(join(dir, f), content);
    assert.deepEqual(outOfDate(files, dir), []);
    assert.deepEqual(outOfDate(next, dir), ['handbook.md', 'index.v1.json', `${LIST}: permissions`]);
    writeFileSync(join(dir, 'index.v1.json'), '{');
    assert.deepEqual(outOfDate(files, dir), ['index.v1.json', 'the old index cannot be read']);
  } finally { rmSync(dir, { recursive: true }); }
});

test('a disabled or removed operation is shown as such', () => {
  const off = changed((o) => { o.feature = { state: 'disabled', reason: 'Its grant can also write.' }; });
  const page = handbookFiles(off, families, 'seeds')['handbook.md']!;
  const own = page.slice(page.indexOf('### `inventory.list/zone`')).split('\n### ')[0]!.slice(4);
  assert.match(own, /\*\*Not available\*\*: switched off by its owner/);
  assert.match(own, /Its grant can also write/);
  assert.doesNotMatch(own, /A request:/);
  const gone = structuredClone(seeds) as any[];
  for (const f of gone) f.operations = f.operations.filter((o: any) => operationId(o) !== LIST);
  const without = compileCatalog(gone, { reviewed }), index = handbookIndex(without, families, 'seeds');
  assert.ok(!index.operations.some((o) => o.operation === LIST));
  assert.deepEqual(index.removed, [LIST]);
  assert.match(handbookMarkdown(index, families), /## Removed[\s\S]*\| `inventory\.list\/zone` \|[\s\S]*\| list zones \| `inventory\.list\/zone` \| no: there is no such variant \|/);
  assert.ok(drift(handbookIndex(now, families, 'seeds'), index).includes('removed'));
  // A whole tool that is gone is not planned again.
  const none = compileCatalog(gone.map((f) => ({ ...f, operations: f.operations.filter((o: any) => o.tool !== 'worker.inspect') })).filter((f) => f.operations.length), { reviewed });
  const last = handbookIndex(none, families, 'seeds');
  assert.ok(!last.planned.some((p) => p.tool === 'worker.inspect'));
  assert.match(handbookMarkdown(last, families), /\| `worker\.inspect` \| \*\*removed\*\* \|/);
});

test('an example that a real call would refuse stops the handbook', () => {
  const spec = (change: (o: any) => void) => { const o: any = structuredClone(now.operations.find((x) => operationId(x) === LIST)); change(o); return () => checkExamples(now, o); };
  assert.doesNotThrow(spec(() => {}));
  for (const bad of [(o: any) => { o.examples[0].request.accountId = 'x'; }, (o: any) => { o.examples[0].request.kind = 'worker'; }, (o: any) => { delete o.examples[0].result.auditId; }, (o: any) => { o.examples[0].result.requestId = '00000000-0000-4000-8000-000000000009'; }, (o: any) => { o.examples.pop(); }]) assert.throws(spec(bad), /Refusal/);
  assert.throws(() => handbookIndex(compileCatalog(seeds, { ungated: true }), families, 'seeds'), /INVALID_CATALOG/);
});

test('text from a fragment stays text', () => {
  for (const [given, not] of [
    ['a | b', /\|/], ['# Heading', /^#/], ['<script>x</script>', /</], ['[go](javascript:x)', /[[\]()]/], ['![x](y)', /!/], ['`code`', /`/], ['one\n\n## two', /\n|##/], ['https://evil.example', /:\/\//], ['www.evil.example', /www\./], ['a@b.example', /@/],
    ['1. item', /^1\. /], ['- item', /^-/], ['\u202Eabc\u200B', /[\u202E\u200B]/], ['&lt;b&gt;', /&lt;/], ['---', /^-/],
  ] as const) assert.doesNotMatch(text(given), not, given);
  for (const bad of ['a`b', 'a|b', 'a\nb', '', '\u202Ea']) assert.throws(() => code(bad), /UNSAFE_TEXT/);
  assert.equal(block({ a: '```\n# x' }).match(/```/g)!.length, 2);
  assert.deepEqual(JSON.parse(block({ a: '`\u202E' }).split('\n').slice(1, -1).join('\n')), { a: '`\u202E' });

  const evil = 'List <img src=x> | [zones](https://evil.example) now.';
  assert.throws(() => changed((o) => { o.description = evil; }), /INVALID_CATALOG/, 'the catalogue refuses it first');
  const index: any = structuredClone(handbookIndex(now, families, 'seeds'));
  for (const o of index.operations) { o.description = evil; o.feature.reason = evil; o.source.source = evil; for (const c of o.permissions.candidates) c.group = evil; }
  const page = handbookMarkdown(index, families);
  assert.doesNotMatch(page, /<img|\]\(https:\/\/evil/);
  assert.deepEqual(headings(page), headings(handbookMarkdown(handbookIndex(now, families, 'seeds'), families)));
});

test('nothing that looks real gets into the handbook', () => {
  const plan = (purpose: string) => { const f: any = structuredClone(families); f.families[0].tools[0].purpose = purpose; return f; };
  for (const canary of ['0123456789abcdef0123456789abcdef', 'Bearer abcdefgh', 'person@mail.example.org', ['', 'home', 'someone', 'x'].join('/')]) assert.throws(() => handbookFiles(now, { ...families, unsupported: [{ action: canary, instead: 'x' }] }, 'seeds'), /UNSAFE_TEXT/, canary);
  assert.doesNotThrow(() => handbookFiles(now, plan('Fine.'), 'seeds'));
});

test('the list of families has each tool once, and an alias is never a tool', () => {
  const broken = (change: (f: any) => void) => { const f = structuredClone(families); change(f); return () => readFamilies(f); };
  for (const bad of [
    (f: any) => { f.families[1].tools.push(f.families[0].tools[0]); }, (f: any) => { f.aliases[0].words = 'job.get'; }, (f: any) => { f.aliases[0].operation = 'no.such'; }, (f: any) => { f.aliases.push(f.aliases[0]); },
    (f: any) => { f.extra = 1; }, (f: any) => { f.families[0].tools[0].purpose = 'two\nlines'; },
  ]) assert.throws(broken(bad), /INVALID_FAMILIES/);
  assert.throws(() => readFamilies(null), /INVALID_FAMILIES/);
});

test('the walkthrough gives each documented outcome and sends nothing', async () => {
  for (const catalog of [now, compileCatalog(await loadFragments(), { reviewed: loadReviewed() })]) {
    const w = await walkthrough(catalog);
    assert.deepEqual(w.steps.filter((s) => !s.asExpected), []);
    assert.equal(w.passed, true);
    assert.ok(w.trace.some((t) => t.decision === 'allowed') && w.trace.some((t) => t.decision === 'denied'));
  }
  assert.equal((await walkthrough(compileCatalog([], { reviewed: [] }))).passed, false, 'nothing to show is not a pass');
});

const approved = (all: readonly Fragment[]) => compileCatalog(all, { reviewed: compileCatalog(all, { ungated: true }).operations.map((o) => reviewedAs(o, 'https://github.com/Scenographist/model/pull/1')) });
/** The stand-ins and one more fragment, with an operation of each other kind. */
function more(change: (all: any[]) => void = () => {}) {
  const ref = 'ref_0000000000000000', small = { type: 'object', additionalProperties: false, required: ['ref'], properties: { ref: { type: 'string', maxLength: 68, pattern: '^ref_[A-Za-z0-9_-]{16,64}$' } } } as const;
  const common = { variant: 'default', discriminator: null, description: 'Something for a test.', scope: { boundary: 'account', targets: ['job'] }, windowHours: null, paging: null, feature: { state: 'offline', reason: null }, source: seeds[0]!.operations[0]!.source, data: small } as const;
  const one = { collection: null, fields: [], supplied: ['ref'] }, none = { auth: 'none', candidates: [], evidence: null } as const;
  const token = (group: string) => ({ auth: 'account-token', candidates: [{ group, scope: 'account' }], evidence: seeds[0]!.operations[0]!.source }) as const;
  const budget = { rateClass: 'test', deadlineMs: 1000, calls: 3, responseBytes: 1000 };
  const made = [
    { ...common, tool: 'job.get', input: {}, provider: { kind: 'journal' }, permissions: none, effect: 'read', projection: one, budget: { ...budget, calls: 0 }, examples: pair(request('job'), { ref }) },
    { ...common, tool: 'state.create', exposure: 'internal', provider: { kind: 'rest', method: 'POST', path: '/accounts/{account_id}/d1/database', params: { account_id: 'account.id' }, query: {}, body: { templateId: 'create-database', templateSha256: '2'.repeat(64), values: {} } }, permissions: token('D1 Write'), effect: 'write', projection: { ...one, supplied: [], fields: [{ from: '/uuid', to: 'ref', transform: 'ref' }] }, budget: { ...budget, calls: 1 }, examples: pair(request('job'), { ref }) },
    { ...common, tool: 'state.configure', uses: ['state.create/default'], provider: { kind: 'local' }, permissions: none, effect: 'write', impacts: ['dns'], atLeast: { development: 'H', preview: 'H', production: 'H' }, projection: one, budget, examples: pair(request('job'), { ref }) },
    { ...common, tool: 'metrics.query', windowHours: 24, provider: { kind: 'graphql', documentId: 'requests-by-hour', documentSha256: '3'.repeat(64), variables: { accountTag: 'account.id' } }, permissions: token('Account Analytics Read'), effect: 'read', projection: { ...one, supplied: [], fields: [{ from: '/t', to: 'ref', transform: 'ref' }] }, budget, examples: pair(request('job', { window: { from: '2026-01-01T00:00:00.000Z', to: '2026-01-01T01:00:00.000Z' } }), { ref }) },
  ].map(({ input: _input, ...o }: any) => operation(o));
  const all: any[] = structuredClone([...seeds, { schema: 'sceno.model.cloudflare.fragment/v1', domain: 'test', issue: 1, seed: false, extends: [], operations: made }]);
  change(all);
  return all as Fragment[];
}
const sectionOf = (page: string, id: string): string => page.slice(page.indexOf(`### \`${id}\``)).split(/\n##/)[0]!;

test('the page says where each part of a request comes from and what an answer holds, for every kind', () => {
  const page = handbookFiles(approved(more()), families, 'all')['handbook.md']!;
  assert.match(sectionOf(page, LIST), /query `account\.id`: `account\.id`/);
  assert.match(sectionOf(page, LIST), /\| Answers with \| a list, from `\/`\. from the provider: [^|]*`ref`/);
  assert.match(sectionOf(page, LIST), /\| `target` \| yes \| reference \|/);
  assert.match(sectionOf(page, LIST), /\| `page` \| no \| object \(`cursor` optional: cursor; /);
  assert.match(sectionOf(page, 'metrics.query/default'), /GraphQL document `requests-by-hour`[\s\S]*variable `accountTag`: `account\.id`[\s\S]*\| Time window \| at most 24 hours \|/);
  assert.match(sectionOf(page, 'job.get/default'), /\| Asks \| the job records of the broker\. Nothing is sent \|/);
  assert.match(sectionOf(page, 'state.create/default'), /Internal: other operations use it[\s\S]*with the reviewed body `create-database`/);
  assert.match(sectionOf(page, 'state.configure/default'), /these operations: `state\.create\/default`[\s\S]*\| Also touches \| `dns` \|/);
  assert.match(page, /\| `state\.create` \| internal, cannot be called \|/);
  assert.match(page, /\| reference \| `ref_` and 16 to 64/);
  const blocked = approved(more((all) => { all.at(-1).operations[1].feature = { state: 'disabled', reason: 'Not yet.' }; }));
  assert.match(sectionOf(handbookFiles(blocked, families, 'all')['handbook.md']!, 'state.configure/default'), /\*\*Not available\*\*: uses an operation that is not available/);
});

test('the order of keys in a fragment changes nothing', () => {
  const turned = (v: any): any => (Array.isArray(v) ? v.map(turned) : v !== null && typeof v === 'object' ? Object.fromEntries(Object.entries(v).reverse().map(([k, x]) => [k, turned(x)])) : v);
  assert.deepEqual(handbookFiles(compileCatalog(turned(seeds), { reviewed }), families, 'seeds'), handbookFiles(now, families, 'seeds'));
});

test('a changed purpose is named, and an example is run before it is printed', () => {
  const plan: any = structuredClone(families);
  plan.families[0].tools[0].purpose = 'Something else.';
  assert.deepEqual(drift(handbookIndex(now, families, 'seeds'), handbookIndex(now, plan, 'seeds')), ['familiesDigest']);
  const index: any = structuredClone(handbookIndex(now, families, 'seeds'));
  index.operations[0].source.source = ['', 'home', 'someone'].join('/');
  assert.throws(() => handbookMarkdown(index, families), /UNSAFE_TEXT/);
  const odd: any = structuredClone(handbookIndex(now, families, 'seeds'));
  odd.operations.find((o: any) => o.operation === LIST).inputSchema.properties.kind = { enum: ['a|b`c'] };
  assert.match(handbookMarkdown(odd, families), /\| `kind` \| yes \| &#34;a&#124;b&#96;c&#34; \|/);
  odd.operations.find((o: any) => o.operation === LIST).effect = 'a|b';
  assert.throws(() => handbookMarkdown(odd, families), /UNSAFE_TEXT: inventory\.list\/zone: /);
});

test('the walkthrough never answers a write, also next to a read of the same tool', async () => {
  for (const variant of ['aaa', 'zzz']) {
    const catalog = approved(more((all) => {
      for (const o of all.at(-1).operations) if (o.tool === 'state.configure') Object.assign(o, { tool: 'job.get', variant });
      const [get, , put] = all.at(-1).operations;
      get.variant = 'get'; get.discriminator = put.discriminator = 'kind';
      for (const o of [get, put]) {
        o.inputSchema.properties.kind = { const: o.variant }; o.inputSchema.required = [...o.inputSchema.required, 'kind'].sort();
        for (const e of o.examples) e.request.kind = o.variant;
      }
    }));
    const w = await walkthrough(catalog);
    assert.equal(w.passed, true);
    const steps = w.steps.filter((s) => s.operation?.startsWith('job.get/'));
    assert.deepEqual(steps.filter((s) => s.operation === `job.get/${variant}`).map((s) => [s.step, s.code]), [['call a write: there is no provider here', 'DENIED']]);
    assert.deepEqual(steps.filter((s) => s.operation === 'job.get/get').map((s) => s.code), [null, 'DENIED', 'INVALID']);
  }
});

test('the walkthrough fails when an answer does not pass the check of the catalogue', async () => {
  const w = await walkthrough(structuredClone(now)); // a copy is not a catalogue, so no answer can be checked
  assert.equal(w.passed, false);
  assert.deepEqual([...new Set(w.steps.filter((s) => !s.asExpected).map((s) => s.step))], ['call it with its example']);
});

test('the commands: a strict check that never writes, also through a link', () => {
  const root = process.cwd(), dir = mkdtempSync(join(tmpdir(), 'handbook-'));
  const run = (script: string, ...args: string[]) => spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', '--import', './src/testing/deny-network.ts', script, ...args], { cwd: root, encoding: 'utf8' });
  const generate = 'src/cloudflare/handbook/reference/generate.ts', file = join(dir, 'handbook.md');
  try {
    assert.equal(run(generate, '--check', ...scope).status, 0);
    assert.equal(run(generate, '--out', dir, ...scope).status, 0);
    assert.equal(readFileSync(file, 'utf8'), readFileSync(join(HANDBOOK_DIR, 'handbook.md'), 'utf8'));
    writeFileSync(file, 'stale');
    symlinkSync(root, join(dir, 'link'));
    for (const script of [generate, join(dir, 'link', generate)]) {
      const r = run(script, '--check', '--out', dir);
      assert.equal(r.status, 1, script);
      assert.match(r.stderr, /Out of date:\n {2}handbook\.md\n/);
    }
    for (const bad of [['--chek'], ['--out'], ['--out', '--seeds'], ['--all'], ['--out='], ['extra']]) assert.notEqual(run(generate, ...bad).status, 0, bad.join(' '));
    assert.equal(readFileSync(file, 'utf8'), 'stale');
    const quick = run('src/cloudflare/handbook/reference/quickstart.ts');
    assert.equal(quick.status, 0);
    assert.match(quick.stdout, /call it with its example \(inventory\.list\/zone\): ok[\s\S]*Every status, error code and data was as the handbook says/);
  } finally { rmSync(dir, { recursive: true }); }
});
