import assert from 'node:assert/strict';
import { test } from 'node:test';
import { digestJson } from '../../src/core/digest.ts';
import { assertValid, canonicalJson, SchemaError, validate, ValidationError } from '../../src/core/json-schema.ts';

const object = (properties: object, required: string[] = []) => ({ type: 'object', additionalProperties: false, properties, required });
const schemaCode = (schema: unknown): string => {
  try { validate(schema, null); return 'none'; } catch (e) { assert.ok(e instanceof SchemaError); return e.code; }
};

test('a schema that is open, unknown, malformed or endless is refused before any value is read', () => {
  const cases: [unknown, string][] = [
    [true, 'UNCONSTRAINED_SCHEMA'], [{ description: 'x' }, 'UNCONSTRAINED_SCHEMA'],
    [{ type: 'string', format: 'uri' }, 'UNSUPPORTED_KEYWORD'],
    [{ type: 'object', properties: {} }, 'OPEN_OBJECT'], [{ type: 'object', additionalProperties: true }, 'OPEN_OBJECT'],
    [{ type: 'array' }, 'OPEN_ARRAY'], [{ type: 'array', prefixItems: [{ type: 'null' }] }, 'OPEN_ARRAY'],
    [{ type: 'text' }, 'BAD_SCHEMA'], [{ type: 'string', pattern: '(' }, 'BAD_SCHEMA'], [{ type: 'string', maxLength: -1 }, 'BAD_SCHEMA'],
    [object({}, ['missing']), 'BAD_SCHEMA'],
    [{ $ref: 'https://example.invalid/x' }, 'UNSUPPORTED_REF'], [{ $ref: '#/$defs/none' }, 'UNRESOLVED_REF'],
    [{ $ref: '#' }, 'REF_CYCLE'],
    [{ $ref: '#/$defs/a', $defs: { a: { anyOf: [{ $ref: '#/$defs/b' }] }, b: { $ref: '#/$defs/a' } } }, 'REF_CYCLE'],
    [{ type: 'null', $defs: { a: { $ref: '#/$defs/a' } } }, 'REF_CYCLE'],
  ];
  for (const [schema, code] of cases) assert.equal(schemaCode(schema), code, JSON.stringify(schema));
});

test('values are checked against every keyword', () => {
  const ok = (schema: unknown, value: unknown): boolean => validate(schema, value).valid;
  const s = object({ id: { type: 'string', pattern: '^[a-z]+$', maxLength: 3 }, n: { type: 'integer', minimum: 1, maximum: 3 } }, ['id']);
  assert.equal(ok(s, { id: 'abc', n: 2 }), true);
  assert.deepEqual(validate(s, { n: 1.5, extra: 1 }).errors.map((e) => e.keyword), ['required', 'type', 'additionalProperties']);
  assert.deepEqual(validate(s, { id: 'ABCD', n: 4 }).errors.map((e) => [e.path, e.keyword]), [['/id', 'maxLength'], ['/id', 'pattern'], ['/n', 'maximum']]);
  const list = { type: 'array', items: { type: 'integer' }, minItems: 1, maxItems: 2, uniqueItems: true };
  assert.deepEqual([[1], [1, 2], [], [1, 2, 3], [1, 1], ['a']].map((v) => ok(list, v)), [true, true, false, false, false, false]);
  assert.equal(ok({ type: 'array', prefixItems: [{ type: 'null' }], items: false }, [null, 1]), false);
  assert.equal(ok({ oneOf: [{ type: 'integer' }, { type: 'number' }] }, 1), false);
  assert.equal(ok({ anyOf: [{ type: 'integer' }, { type: 'number' }] }, 1), true);
  assert.equal(ok({ const: { b: 1, a: 2 } }, { a: 2, b: 1 }), true);
  const tree = { ...object({ next: { anyOf: [{ $ref: '#' }, { type: 'null' }] } }, ['next']) };
  assert.equal(ok(tree, { next: { next: null } }), true);
  assert.equal(ok(object({}), JSON.parse('{"__proto__": 1}')), false);
});

test('values JSON cannot hold never pass', () => {
  const sparse: unknown[] = []; sparse.length = 3;
  const cases = [Number.NaN, undefined, new Date(0), sparse, new Proxy({}, {}), Object.defineProperty({}, 'a', { get: () => 1, enumerable: true })];
  for (const v of cases) assert.equal(validate({ type: ['object', 'array', 'number'], additionalProperties: false, items: { type: 'null' } }, v).valid, false);
  assert.throws(() => canonicalJson({ a: undefined }), TypeError);
  assert.throws(() => assertValid({ type: 'null' }, 1, 'thing'), (e) => e instanceof ValidationError && /thing/.test(e.message));
});

test('digests ignore key order and nothing else', () => {
  assert.equal(digestJson({ a: 1, b: [1, 2] }), digestJson({ b: [1, 2], a: 1 }));
  assert.notEqual(digestJson({ a: [1, 2] }), digestJson({ a: [2, 1] }));
  assert.equal(canonicalJson(JSON.parse('{"__proto__":{"b":1,"a":2}}')), '{"__proto__":{"a":2,"b":1}}');
});

test('canonical JSON sorts number-like keys as text, as the product does', () => {
  assert.equal(canonicalJson({ a: 3, 9: 2, 10: 1 }), '{"10":1,"9":2,"a":3}');
  assert.equal(canonicalJson([{ 2: { b: 1, 10: 0 } }]), '[{"2":{"10":0,"b":1}}]');
  const plain = { a: [], b: {}, c: [1, { d: 'x"\n', e: null }], f: -0 };
  for (const indent of [0, 2]) assert.equal(canonicalJson(plain, indent), JSON.stringify(plain, null, indent), 'otherwise the text is what JSON.stringify writes');
});
