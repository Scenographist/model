// The product and this repository each wrote a reader for the same contract. Equal files do not show that both read them
// alike, so both get the same messages here, altered in one place at a time. Needs a product with its client (its #1170).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Refusal } from '../../src/core/refusal.ts';
import { productModules } from '../../src/product/index.ts';
import { readRequest, readResponse } from '../../src/service/contract.ts';
import { needsProduct, product } from '../product/support.ts';
import { cases } from './support.ts';

const FILE = 'worker/services/modelContract.ts';
const needs = 'skip' in needsProduct ? needsProduct : product().has(FILE) ? {} : { skip: 'the product has no client of the model service at this commit' };
interface Theirs { readModelRequest(value: unknown): Promise<string | null>; readModelResponse(value: unknown, request: unknown, body: string): Promise<{ problem: string | null }> }
type Json = null | boolean | number | string | Json[] | { [k: string]: Json };

const ODD: readonly Json[] = [null, '', ' ', 0, -1, 1.5, 1e308, true, [], {}, 'x'.repeat(5000), 'a'.repeat(64), 'A'.repeat(64), '\ud800'];
/** The message with one place changed: removed, doubled, extended, or replaced by something odd or a little different. */
function* altered(value: Json, path: string[] = []): Generator<[string, (root: Json) => Json]> {
  const at = (change: (o: Record<string, Json>, k: string) => void) => (root: Json): Json => {
    const copy = structuredClone(root), keys = [...path], last = keys.pop()!;
    change(keys.reduce((o, k) => (o as Record<string, Json>)[k]!, copy) as Record<string, Json>, last);
    return copy;
  };
  const name = path.join('/');
  if (path.length) {
    yield [`${name} gone`, at((o, k) => { if (Array.isArray(o)) o.splice(Number(k), 1); else delete o[k]; })];
    for (const odd of ODD) yield [`${name} = ${JSON.stringify(odd).slice(0, 20)}`, at((o, k) => { o[k] = odd; })];
    if (typeof value === 'number') for (const n of [value + 1, value - 1, value * 1000]) yield [`${name} = ${n}`, at((o, k) => { o[k] = n; })];
    if (typeof value === 'string') for (const s of [`${value}x`, value.slice(1), value.toUpperCase()]) yield [`${name} ~ ${s.slice(0, 20)}`, at((o, k) => { o[k] = s; })];
  }
  if (Array.isArray(value)) { if (value.length) yield [`${name} twice`, at((o, k) => { (o[k] as Json[]).push(structuredClone(value[0]!)); })]; }
  else if (typeof value === 'object' && value !== null) yield path.length ? [`${name} + field`, at((o, k) => { (o[k] as Record<string, Json>)['more'] = 1; })] : ['+ field', (root) => ({ ...(root as object), more: 1 })];
  if (typeof value === 'object' && value !== null) for (const [k, v] of Object.entries(value)) yield* altered(v, [...path, k]);
}
const codeOf = (read: () => unknown): string | null => { try { read(); return null; } catch (e) { if (e instanceof Refusal) return String(e.code); throw e; } };

test('both sides accept and refuse the same altered messages, with the same code', needs, async () => {
  const theirs = await productModules(product(), ['zod', 'node:crypto']).load<Theirs>(FILE);
  const request = JSON.parse(cases.request.text) as Json, response = JSON.parse(cases.response.text) as Json, read = readRequest(cases.request.text), differ: string[] = [];
  let count = 0, refused = 0;
  // The service refuses some text before it looks at the contract, such as a number that no double holds exactly. The product
  // parses first. Then the name may differ, and the refusal may not.
  const compare = (what: string, ours: string | null, other: string | null): void => { count++; if (other !== null) refused++; if (ours !== other && !(ours === 'MALFORMED_JSON' && other !== null)) differ.push(`${what}: here ${ours}, there ${other}`); };
  assert.deepEqual([codeOf(() => readRequest(JSON.stringify(request))), await theirs.readModelRequest(request)], [null, null]);
  for (const [what, change] of altered(request)) { const m = change(request); compare(`request ${what}`, codeOf(() => readRequest(JSON.stringify(m))), await theirs.readModelRequest(JSON.parse(JSON.stringify(m)))); }
  for (const [what, change] of altered(response)) { const m = change(response); compare(`response ${what}`, codeOf(() => readResponse(JSON.stringify(m), read, cases.request.text)), (await theirs.readModelResponse(JSON.parse(JSON.stringify(m)), request, cases.request.text)).problem); }
  assert.deepEqual(differ, []);
  assert.ok(count > 1000 && refused > count / 2 && refused < count, `${count} messages, ${refused} refused`);
});
