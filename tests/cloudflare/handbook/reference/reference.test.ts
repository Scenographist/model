import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { compileCatalog, type Fragment, loadFragments, loadReviewed, operationId, reviewedAs } from '../../../../src/cloudflare/architecture/catalog/index.ts';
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

test('the committed handbook is what the stand-ins generate, in any order', async () => {
  assert.deepEqual(outOfDate(await currentFiles(false)), []);
  assert.deepEqual(handbookFiles(compileCatalog([...seeds].reverse(), { reviewed: [...reviewed].reverse() }), families, 'seeds'), await currentFiles(false));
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
  const index = handbookIndex(compileCatalog(gone, { reviewed }), families, 'seeds');
  assert.ok(!index.operations.some((o) => o.operation === LIST));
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
  assert.deepEqual(headings(page), headings(readFileSync(join(HANDBOOK_DIR, 'handbook.md'), 'utf8')));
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
    assert.deepEqual([w.passed, w.outbound], [true, 0]);
    assert.ok(w.trace.some((t) => t.decision === 'allowed') && w.trace.some((t) => t.decision === 'denied'));
  }
  assert.equal((await walkthrough(compileCatalog([], { reviewed: [] }))).passed, false, 'nothing to show is not a pass');
});
