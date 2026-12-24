import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildPacket, plain, privateShapes, readPatch, render, requireInert } from '../../src/review/index.ts';
import type { PacketInput } from '../../src/review/index.ts';
import { recordDigest } from '../../src/policy/index.ts';
import { ciFor, edit, packetInput, PATCH, receiptFor, reviewOf, SOURCE_EDIT, SRC, TEST, TEST_EDIT, TRUST, WRITER } from './helpers.ts';

const blockers = (over: Partial<PacketInput> = {}, patch = PATCH, files?: readonly string[]): readonly string[] => buildPacket(packetInput(patch, over, files)).blockers;

describe('review packet', () => {
  it('is ready only with everything in place, and allows nothing even then', () => {
    const p = buildPacket(packetInput());
    assert.deepEqual([p.state, p.blockers, p.authorizesAction, p.evidence], ['ready-for-owner', [], false, 'synthetic']);
    assert.deepEqual(p.files.map((f) => [f.path, f.kind, f.area, f.added, f.removed]), [[SRC, 'modified', 'source', 1, 1], [TEST, 'added', 'test', 2, 0]]);
    assert.deepEqual([p.components, p.tests.failedBefore, p.reviewMinutes], [['geometry'], ['one foot'], 12]);
    const { digest, ...body } = p;
    assert.equal(recordDigest(body), digest);
    assert.deepEqual(buildPacket(packetInput()), p);
  });

  it('blocks on each missing or changed part', () => {
    const r = receiptFor(PATCH);
    const v = reviewOf(r, PATCH);
    const cases: [string, Partial<PacketInput>][] = [
      ['patch-changed', { patch: Buffer.from(PATCH.replace('0.3048;', '0.3049;')) }],
      ['receipt-altered', { receipt: { ...r, outcome: 'verified', writer: 'somebody' } }],
      ['not-verified', { receipt: receiptFor(PATCH, { outcome: 'rejected' }) }],
      ['receipt-not-issued', { trusted: { ...TRUST, receipt: () => false } }],
      ['ci-not-issued', { trusted: { ...TRUST, ci: () => false } }],
      ['reviewer-unknown', { trusted: { ...TRUST, review: () => false } }],
      ['reviewer-unknown', { reviews: [{ ...v, reviewer: 'agent-security-1' }] }],
      ['reviewer-unknown', { reviews: [{ ...v, reviewer: 'Agent-cad-1' }] }],
      ['not-verified', { receipt: receiptFor(PATCH, { sealed: null }) }],
      ['not-verified', { receipt: receiptFor(PATCH, { sealedFailedBefore: false }) }],
      ['not-verified', { receipt: receiptFor(PATCH, { replays: [] }) }],
      ['not-verified', { receipt: receiptFor(PATCH, { replays: [r.replays[0]] }) }],
      ['not-verified', { receipt: receiptFor(PATCH, { replays: [r.replays[1], r.replays[1]] }) }],
      ['not-verified', { receipt: receiptFor(PATCH, { replays: r.replays.map((x) => ({ ...x, by: x.by === 'runner-1' ? WRITER : x.by })) }) }],
      ['not-verified', { receipt: receiptFor(PATCH, { replays: [r.replays[0], { ...r.replays[1]!, repaired: { ...r.replays[1]!.repaired, outputSha256: 'a'.repeat(64) } }] }) }],
      ['not-verified', { receipt: receiptFor(PATCH, { replays: r.replays.map((x) => ({ ...x, baseline: { ...x.repaired } })) }) }],
      ['not-verified', { receipt: receiptFor(PATCH, { replays: r.replays.map((x) => ({ ...x, repaired: { ...x.repaired, passed: ['zero'] } })) }) }],
      ['not-verified', { receipt: receiptFor(PATCH, { replays: r.replays.map((x) => ({ ...x, after: x.after.map((y) => ({ ...y, outputSha256: 'a'.repeat(64) })) })) }) }],
      ['not-verified', { receipt: receiptFor(PATCH, { resultTree: 'd'.repeat(40) }) }],
      ...(['patchDigest', 'startSha', 'resultTree', 'producedBy', 'verifiedBy', 'outcome'] as const).map((k): [string, Partial<PacketInput>] => ['not-verified', { receipt: receiptFor(PATCH, { sealed: { ...r.sealed, [k]: 'other' } }) }]),
      ['not-verified', { receipt: receiptFor(PATCH, { isolation: { qualified: false, problems: [], observed: null } }) }],
      ['verifier-not-separate', { receipt: receiptFor(PATCH, { sealed: { outcome: 'pass', verifiedBy: WRITER } }) }],
      ['ci-missing', { baseCi: null }],
      ['ci-altered', { baseCi: { ...ciFor(), conclusion: 'independently-verified' } }],
      ['ci-for-another-commit', { baseCi: ciFor({}, 'd'.repeat(40)) }],
      ['ci-stale', { baseCi: ciFor({ superseded: true }) }],
      ['ci-failed', { baseCi: ciFor({ conclusion: 'failed' }) }],
      ['ci-incomplete', { baseCi: ciFor({ conclusion: 'incomplete' }) }],
      ['ci-unverified', { baseCi: ciFor({ conclusion: 'unverified' }) }],
      ['review-missing', { reviews: [] }],
      ['review-missing', { requiredRoles: ['cad', 'security'] }],
      ['review-missing', { requiredRoles: [] }],
      ['reviewer-objects', { reviews: [{ ...v, objections: ['the rounding is wrong'] }] }],
      ['reviewer-objects', { reviews: [v, { ...v, reviewer: 'agent-security-1', role: 'security', verdict: 'reject', objections: ['wrong'] }] }],
      ['reviewer-not-separate', { reviews: [{ ...v, reviewer: WRITER, role: 'geometry' }] }],
      ['reviewer-not-separate', { reviews: [{ ...v, reviewer: 'runner-1' }] }],
      ['reviewer-not-separate', { reviews: [v, v] }],
      ['stale-review', { reviews: [{ ...v, baseSha: 'd'.repeat(40) }] }],
      ['stale-review', { reviews: [{ ...v, patchDigest: 'd'.repeat(64) }] }],
      ['stale-review', { reviews: [{ ...v, receiptDigest: 'd'.repeat(64) }] }],
      ['review-incomplete', { reviews: [{ ...v, sawOriginalFailure: false }] }],
      ['review-incomplete', { reviews: [{ ...v, inspectedTests: [] }] }],
      ['invalid-review', { reviews: [{ ...v, minutes: 0 }] }],
      ['invalid-review', { reviews: [{ ...v, inspectedTests: [TEST, '| a\n# b'] }] }],
      ['invalid-review', { reviews: [{ ...v, reviewer: 'agent-cad-1\n' }] }],
      ['invalid-review', { reviews: [{ ...v, approvesAll: true } as never] }],
      ['open-security-finding', { findings: [{ severity: 'medium', open: true, summary: 'x' }] }],
      ['risks-not-stated', { risks: [] }],
      ['out-of-scope', { scope: [SRC] }],
      ['unowned-path', { componentOf: () => null }],
      ['invalid-issue', { issue: { ...packetInput().issue, number: 0 } }],
    ];
    for (const [want, over] of cases) {
      const p = buildPacket(packetInput(PATCH, over));
      assert.equal(p.state, 'blocked', want);
      assert.ok(p.blockers.includes(want), `${want}: ${p.blockers.join()}`);
      assert.ok(render(p).includes('**Blocked.**'));
    }
    assert.ok(blockers({ title: '***' }).includes('invalid-title'));
  });

  it('allows closed or low findings', () => {
    assert.deepEqual(blockers({ findings: [{ severity: 'high', open: false, summary: 'fixed' }, { severity: 'low', open: true, summary: 'note' }] }), []);
  });

  it('reads dangerous kinds of change from the bytes', () => {
    const one = (path: string, text = edit(path, '@@ -1 +1 @@\n-a\n+b\n')): readonly string[] => blockers({ scope: [path, SRC, TEST], componentOf: () => 'x' }, PATCH + text, [SRC, TEST, path]);
    for (const path of ['bun.lock', 'bun.lockb', 'uv.lock', 'a/poetry.lock', 'requirements-dev.in', 'Dockerfile', 'web/dev.Dockerfile', '.npmrc', '.gitmodules', 'PACKAGE.JSON']) assert.ok(one(path).includes('dependency-change'), path);
    for (const path of ['wrangler.toml', '.gitlab-ci.yml', '.gitattributes', '.husky/pre-commit']) assert.ok(one(path).includes('ci-change'), path);
    for (const path of ['schema.sql', 'db/migrate/1.rb', 'server/Migrations/1.ts']) assert.ok(one(path).includes('migration-needs-a-person'), path);
    assert.ok(one('a/old.test.mjs', edit('a/old.test.mjs', '@@ -1,2 +1 @@\n-a\n-b\n+c\n')).includes('test-shrunk'));
    assert.ok(one('client/package.json').includes('dependency-change'));
    assert.ok(one('package-lock.json').includes('dependency-change'));
    assert.ok(one('migrations/0001.sql').includes('migration-needs-a-person'));
    assert.ok(one('.github/workflows/ci.yml').includes('ci-change'));
    assert.ok(one('a/old.test.mjs', edit('a/old.test.mjs', '@@ -1 +0,0 @@\n-a\n', `deleted file mode 100644\nindex ${'1'.repeat(40)}..${'0'.repeat(40)}`)).includes('test-removed'));
    assert.deepEqual(blockers({}, SOURCE_EDIT, [SRC]).filter((b) => b !== 'review-incomplete'), ['no-regression-test']);
    // A file the receipt does not list.
    assert.ok(blockers({ scope: [SRC, TEST, 'x.mjs'], componentOf: () => 'x' }, PATCH + edit('x.mjs', '@@ -1 +1 @@\n-a\n+b\n'), [SRC, TEST]).includes('out-of-scope'));
  });

  it('is not misled by content that looks like a header', () => {
    const tricky = edit(SRC, '@@ -1,2 +1,2 @@\n-diff --git a/x b/x\n+diff --git a/package.json b/package.json\n export const a = 1;\n');
    assert.deepEqual(readPatch(Buffer.from(tricky))?.files.map((f) => f.path), [SRC]);
    const api = readPatch(Buffer.from(edit(SRC, '@@ -1,2 +1,2 @@\n-export const gone = 1;\n-export function kept() {}\n+export async function kept(a) {}\n+export class Fresh {}\n')));
    assert.deepEqual([api?.added, api?.removed], [['Fresh'], ['gone']]);
    for (const bad of ['', 'hello', SOURCE_EDIT.split('\n').slice(0, -2).join('\n'), PATCH + SOURCE_EDIT, edit(SRC, '', 'new file mode 120000'), edit(SRC, '', 'rename from a'), 'diff --git "a/x\\303" "b/x\\303"\n', edit(SRC, '', 'old mode 100644\nnew mode 100755')]) assert.equal(readPatch(Buffer.from(bad)), null, bad.slice(0, 40));
    assert.equal(readPatch(Buffer.from(`${TEST_EDIT}\\ No newline at end of file\n`))?.files.length, 1);
  });
});

describe('text in a draft', () => {
  const hostile = ['Closes #12', 'fixes example/repo#12', 'Resolves https://github.com/o/r/issues/1', 'closes GH-7', 'cc @octocat and @org/team', '<!-- hidden --> <img src=x>', '[x](javascript:alert(1))', '| a | b |', '`code` **bold**', 'a\u202eb\u200bc', '&#35;5 &#64;octocat', 'closes\n#5', 'www.example.com', 'fixes github.com/o/r/issues/1', 'closes _GH-7'];
  it('never closes, links, mentions or marks up anything', () => {
    for (const text of hostile) {
      const p = buildPacket(packetInput(PATCH, { title: `Repair ${text}`, risks: [text], findings: [{ severity: 'low', open: true, summary: text }], reviews: [{ ...packetInput().reviews[0]!, objections: [text] }], issue: { ...packetInput().issue, title: text } }));
      assert.deepEqual(p.blockers, ['reviewer-objects', 'review-missing'].sort(), text);
      const body = render(p);
      const seen = body.replace(/&#(\d+);/g, (_, n: string) => String.fromCharCode(Number(n)));
      assert.doesNotMatch(seen, /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\b:?\s+(?:[\w./-]*#\d|GH-\d|https?:)/i, text);
      assert.doesNotMatch(seen, /@[a-z]/i, text);
      assert.doesNotMatch(body, /https?:|<!--|<img|\]\(/i, text);
      assert.doesNotMatch(p.title, /[#@<>`]|https?:/);
    }
    assert.equal(plain('x'.repeat(9999)).length, 500);
    for (const body of ['Closes #1', 'see https://x.test', 'hi @octocat', '<b>', 'GH-1']) assert.throws(() => requireInert(body), { code: 'unsafe-body' });
  });

  it('withholds all free text when any of it looks private', () => {
    // Joined here so that no such string stands in the repository.
    const secrets = [['ghp', '_', 'a'.repeat(36)], ['-----BEGIN ', 'PRIVATE KEY-----'], ['AKIA', 'ABCDEFGHIJKLMNOP'], ['password = "', 'hunter2hunter2"'], ['someone', '@', 'mail.test'], ['/home/', 'somebody/x'], ['Authorization: ', 'Bearer abcdefghijk'], ['https://u:', 'pw@host.test/'],
      ['password=', 'hunter2hunter2'], ['AWS_SECRET_', 'ACCESS_KEY=abcdefghijklmnop'], ['DB_PASS', 'WORD=correcthorse'], ['sk', '_live_', 'a'.repeat(24)], ['npm', '_', 'a'.repeat(36)], ['hf', '_', 'a'.repeat(34)], ['Bearer ', 'abcdefghijklmnopqrst'], ['Cookie: sid=', 'abcdefghijk'], ['/root/', '.ssh/x'], ['ghp', '_\u200b', 'a'.repeat(36)], ['pass\u00adword = "', 'hunter2hunter2"']].map((s) => s.join(''));
    for (const secret of secrets) {
      assert.equal(privateShapes(secret).length > 0, true, secret.slice(0, 8));
      const p = buildPacket(packetInput(PATCH, { risks: [`log said ${secret}`] }));
      assert.ok(p.blockers.includes('private-text'));
      assert.ok(!render(p).includes(secret) && !JSON.stringify(p).includes(secret));
    }
    for (const ordinary of ['const password = readInput();', 'token: string', 'secretary = 5', 'apiKey: options.apiKey', 'the bearer of this']) assert.deepEqual(privateShapes(ordinary), [], ordinary);
    const v = packetInput().reviews[0]!;
    const hidden = buildPacket(packetInput(PATCH, { reviews: [{ ...v, inspectedTests: [TEST, `a/${secrets[0]}.mjs`] }] }));
    assert.ok(hidden.blockers.includes('private-text') && !JSON.stringify(hidden).includes(secrets[0]!));
    assert.ok(blockers({}, PATCH.replace("'one foot'", `'${secrets[0]}'`)).includes('private-text'), 'a patch is searched too');
  });
});
