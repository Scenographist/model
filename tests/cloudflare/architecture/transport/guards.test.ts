// Rules of the transport that could be broken without any other test noticing. Each test fails when its rule is damaged.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { itemsOf, nextPage, readAnswer } from '../../../../src/cloudflare/architecture/transport/answer.ts';
import { fragment } from './support.ts';

test('a header that is not text says nothing', () => {
  const spec = fragment.operations[0] as never, ray = '0123456789abcdef-AMS', body = '{}';
  assert.equal(readAnswer(spec, { status: 503, headers: { 'cf-ray': ray }, body }, 0).providerRequestId, ray);
  for (const headers of [{ 'cf-ray': [ray] }, { 'cf-ray': { toString: () => ray } }, Object.create({ 'cf-ray': ray })]) assert.equal(readAnswer(spec, { status: 503, headers, body }, 0).providerRequestId, null);
  const { waitMs, restMs } = readAnswer(spec, { status: 429, headers: {}, body }, 0);
  const odd = readAnswer(spec, { status: 429, headers: { 'retry-after': ['5'], ratelimit: ['x'] }, body }, 0);
  assert.deepEqual([odd.waitMs, odd.restMs], [waitMs, restMs]);
});

test('a list whose rows have no usable name is not a list', () => {
  const spec = fragment.operations[0] as never, row = (id: unknown): unknown => [{ id, name: 'a' }];
  for (const id of ['x', 'x'.repeat(512), 7, 0]) assert.equal(itemsOf(spec, row(id))?.length, 1, String(id));
  for (const id of [undefined, null, '', 'x'.repeat(513), 1.5, {}, ['x'], true]) assert.equal(itemsOf(spec, row(id)), null, String(id));
});

test('a list ends when there is no next place, and says so when that place cannot be used', () => {
  const by = (codec: string) => ({ ...fragment.operations[0], paging: { ...fragment.operations[0]!.paging, codec } }) as never;
  const next = (codec: string, info: object) => nextPage(by(codec), info as never, 1, 100, 100);
  for (const none of [undefined, null, '']) {
    assert.equal(next('page_token', { next_page_token: none }), null);
    assert.equal(next('cursor', { cursor: none, cursors: { after: none } }), null);
    assert.deepEqual(next('cursor', { cursor: none, cursors: { after: 'b' } }), { number: 2, cursor: 'b' });
  }
  for (const odd of [7, {}, 'a\nb', 'x'.repeat(2049)]) for (const [codec, info] of [['page_token', { next_page_token: odd }], ['cursor', { cursor: odd }]] as const) assert.equal(next(codec, info), undefined, `${codec} ${String(odd)}`);
});
