import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { PLANNER_REASONS } from '../../../../src/cloudflare/architecture/broker-release/host/index.ts';
import { EXECUTOR_REASONS } from '../../../../src/cloudflare/changes/hosted/index.ts';

test('every word with which a last check can stop a change may stand in the ledger', () => {
  const known = new Set([...PLANNER_REASONS, ...EXECUTOR_REASONS]), read = (file: string): string => readFileSync(new URL(`../../../../src/cloudflare/changes/${file}`, import.meta.url), 'utf8');
  /** One function, from its name to the brace that closes it at the start of a line. */
  const body = (file: string, name: string): string => { const s = read(file), at = s.indexOf(`function ${name}(`); assert.ok(at > 0, name); return s.slice(at, s.indexOf('\n}', at)); };
  const words = [
    ...['stateGuard'].map((n) => body('state-changes/changes.ts', n)), ...['edgeGuard', 'edgeEarly'].map((n) => body('edge-changes/changes.ts', n)), ...['beforeWrite', 'migrationProblem'].map((n) => body('dev-release/release.ts', n)),
    ...['caseGuard', 'caseEarly', 'stillHealthy'].map((n) => body('recovery/cases.ts', n)), body('recovery/rules.ts', 'judge'),
  ].flatMap((s) => [...s.matchAll(/(?:return|stop\(|fail\(|wait\(|code:|[?:])\s*'([A-Z][A-Z_]+)'/g)].map((m) => m[1]!))
    .concat([...read('edge-changes/rules.ts').matchAll(/stop\('([A-Z_]+)'/g)].map((m) => m[1]!), [...read('recovery/rules.ts').matchAll(/([A-Z_]+): \['stop'/g)].map((m) => m[1]!));
  assert.ok(words.length > 60, String(words.length));
  assert.deepEqual([...new Set(words)].filter((w) => !known.has(w) && w !== 'HEALTHY').sort(), []);
  for (const w of EXECUTOR_REASONS) assert.match(w, /^[A-Z][A-Z_]{0,39}$/);
});
