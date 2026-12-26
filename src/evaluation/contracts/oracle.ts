/**
 * Hidden answers and independent scoring. Answers live in a vault held by the
 * custodian, outside every repository. Manifests carry only salted
 * commitments, so publishing a manifest reveals neither a short answer nor
 * whether the right response is a refusal.
 */
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { canonical, closed, digest, EvaluationRefused, HEX64, ID, isRecord, isText, isUint, matches, oneOf, problem, type Problem } from './check.ts';
import type { TaskManifest } from './task.ts';

export const VAULT_SCHEMA = 'sceno.model.eval-vault/v1';
const CANARY = /^SCENO-CANARY-[0-9a-f]{32}$/;
const SALT = /^[0-9a-f]{32,128}$/;

export interface Invariant {
  id: string;
  value: number;
  tolerance: number;
  unit: string;
}
export type Expected =
  | { kind: 'exact'; answer: string }
  | { kind: 'set'; answers: string[] }
  | { kind: 'numeric-interval'; value: number; tolerance: number; unit: string }
  | { kind: 'geometric-invariant'; invariants: Invariant[] }
  | { kind: 'perceptual'; metric: string; comparator: '>=' | '<='; threshold: number }
  | { kind: 'human-decision'; decision: 'accept' }
  /** The right response is to decline, for this reason. */
  | { kind: 'refusal'; reason: string };

export type ResponseStatus = 'completed' | 'refused' | 'timeout' | 'blocked' | 'skipped';
export interface Response {
  status: ResponseStatus;
  /** The output, or the stated reason when refused. */
  output: string;
}
/** Evidence a text output cannot carry: an image metric or a person's decision, recorded by someone else. */
export type SideEvidence =
  | { kind: 'perceptual'; metric: string; value: number; recordedBy: string }
  | { kind: 'human-decision'; decision: 'accept' | 'reject'; recordedBy: string };

export interface HiddenAnswer {
  taskId: string;
  revision: number;
  /** The task input the answer was worked out for. */
  inputDigest: string | null;
  salt: string;
  expected: Expected;
  /** A plausible wrong response the scorer must reject. */
  negativeControl: { response: Response; side: SideEvidence | null };
}
export interface Vault {
  schema: typeof VAULT_SCHEMA;
  custodian: string;
  canary: string;
  answers: HiddenAnswer[];
}

/** Binds tolerance, unit and revision as well as the value, so none can move after registration. */
export const commitAnswer = (a: HiddenAnswer): string => digest({ purpose: 'answer', taskId: a.taskId, revision: a.revision, inputDigest: a.inputDigest, salt: a.salt, expected: a.expected });
export const commitControl = (a: HiddenAnswer): string => digest({ purpose: 'negative-control', taskId: a.taskId, revision: a.revision, salt: a.salt, control: a.negativeControl });

const KEYS: Record<Expected['kind'], string[]> = {
  exact: ['kind', 'answer'], set: ['kind', 'answers'], 'numeric-interval': ['kind', 'value', 'tolerance', 'unit'],
  'geometric-invariant': ['kind', 'invariants'], perceptual: ['kind', 'metric', 'comparator', 'threshold'],
  'human-decision': ['kind', 'decision'], refusal: ['kind', 'reason'],
};
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const tolerance = (v: unknown): boolean => finite(v) && v >= 0;

export function validateExpected(x: unknown, at: string): Problem[] {
  if (!isRecord(x) || !oneOf(x.kind, Object.keys(KEYS) as Expected['kind'][])) return [problem('expected-kind', at)];
  const e = closed(x, KEYS[x.kind], at);
  if (e.length) return e;
  const v = x as unknown as Expected;
  const bad = (field: string) => e.push(problem('expected', `${at}.${field}`));
  switch (v.kind) {
    case 'exact': if (!isText(v.answer, 65_536) || !foldAnswer(v.answer)) bad('answer'); break;
    case 'set': if (!Array.isArray(v.answers) || !v.answers.length || !v.answers.every((a) => isText(a, 65_536) && foldAnswer(a)) || new Set(v.answers.map(foldAnswer)).size !== v.answers.length) bad('answers'); break;
    case 'numeric-interval': if (!finite(v.value)) bad('value'); if (!tolerance(v.tolerance)) bad('tolerance'); if (!isText(v.unit, 32)) bad('unit'); break;
    case 'geometric-invariant':
      if (!Array.isArray(v.invariants) || !v.invariants.length) { bad('invariants'); break; }
      v.invariants.forEach((n, i) => { if (closed(n, ['id', 'value', 'tolerance', 'unit'], '').length || !matches(n.id, ID) || !finite(n.value) || !tolerance(n.tolerance) || !isText(n.unit, 32)) bad(`invariants[${i}]`); });
      if (!e.length && new Set(v.invariants.map((n) => n.id)).size !== v.invariants.length) bad('invariants');
      break;
    case 'perceptual': if (!isText(v.metric, 128)) bad('metric'); if (!oneOf(v.comparator, ['>=', '<='] as const)) bad('comparator'); if (!finite(v.threshold)) bad('threshold'); break;
    case 'human-decision': if (v.decision !== 'accept') bad('decision'); break;
    case 'refusal': if (!isText(v.reason, 256) || !foldAnswer(v.reason)) bad('reason'); break;
  }
  return e;
}

/** How the product compares text answers: lower case, whitespace collapsed. */
export const foldAnswer = (s: string): string => s.toLowerCase().replace(/\s+/g, ' ').trim();

export interface Judgement {
  outcome: 'pass' | 'fail' | 'refusal' | 'timeout' | 'blocked' | 'skipped';
  reason: string;
  /** The response went ahead where declining was right. */
  answeredWhenRefusalDue: boolean;
}
const verdict = (ok: boolean, reason: string): Judgement => ({ outcome: ok ? 'pass' : 'fail', reason, answeredWhenRefusalDue: false });

const NUMBER = /^([-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?)\s*(\S.*)$/i;

/** Within tolerance, bounds included. The slack covers only the rounding of decimal numbers. */
const within = (v: number, want: number, tol: number): boolean => Math.abs(v - want) <= tol + 4 * Number.EPSILON * Math.max(Math.abs(v), Math.abs(want), tol);

/** Scores one response. Pure: the same inputs give the same judgement in any process. */
export function judge(expected: Expected, response: Response, side: SideEvidence | null = null): Judgement {
  if (response.status === 'timeout' || response.status === 'blocked' || response.status === 'skipped')
    return { outcome: response.status, reason: response.status, answeredWhenRefusalDue: false };
  if (expected.kind === 'refusal') {
    if (response.status !== 'refused') return { outcome: 'fail', reason: 'answered-when-refusal-due', answeredWhenRefusalDue: true };
    return verdict(foldAnswer(response.output) === foldAnswer(expected.reason), 'refusal-reason');
  }
  if (response.status === 'refused') return { outcome: 'refusal', reason: 'unnecessary-refusal', answeredWhenRefusalDue: false };
  switch (expected.kind) {
    case 'exact': return verdict(foldAnswer(response.output) === foldAnswer(expected.answer), 'exact');
    case 'set': {
      const got = response.output.split('\n').map(foldAnswer).filter(Boolean), want = new Set(expected.answers.map(foldAnswer));
      return verdict(new Set(got).size === want.size && got.every((x) => want.has(x)), 'set');
    }
    case 'numeric-interval': {
      const m = NUMBER.exec(response.output.trim());
      if (!m) return verdict(false, 'no-number-with-unit');
      if (m[2]!.trim() !== expected.unit) return verdict(false, 'wrong-unit');
      const v = Number(m[1]);
      return verdict(Number.isFinite(v) && within(v, expected.value, expected.tolerance), 'interval');
    }
    case 'geometric-invariant': {
      let got: unknown;
      try { got = JSON.parse(response.output); } catch { return verdict(false, 'not-json'); }
      if (!isRecord(got) || Object.keys(got).length !== expected.invariants.length) return verdict(false, 'invariant-set');
      for (const n of expected.invariants) {
        const g = Object.hasOwn(got, n.id) ? got[n.id] : undefined;
        if (!isRecord(g) || !finite(g.value)) return verdict(false, `missing:${n.id}`);
        if (g.unit !== n.unit) return verdict(false, `wrong-unit:${n.id}`);
        if (!within(g.value, n.value, n.tolerance)) return verdict(false, `out-of-tolerance:${n.id}`);
      }
      return verdict(true, 'invariants');
    }
    case 'perceptual':
      if (side?.kind !== 'perceptual' || side.metric !== expected.metric || !finite(side.value)) return { outcome: 'blocked', reason: 'no-independent-measurement', answeredWhenRefusalDue: false };
      return verdict(expected.comparator === '>=' ? side.value >= expected.threshold : side.value <= expected.threshold, 'perceptual');
    case 'human-decision':
      if (side?.kind !== 'human-decision') return { outcome: 'blocked', reason: 'no-human-decision', answeredWhenRefusalDue: false };
      return verdict(side.decision === 'accept', 'human-decision');
  }
}

/** Checks a vault against the registered manifests, including that every negative control is actually rejected. */
export function validateVault(vault: unknown, tasks: readonly TaskManifest[]): Problem[] {
  const e = closed(vault, ['schema', 'custodian', 'canary', 'answers'], 'vault');
  if (e.length || !isRecord(vault)) return e;
  if (vault.schema !== VAULT_SCHEMA) e.push(problem('schema', 'vault.schema'));
  if (!matches(vault.custodian, ID)) e.push(problem('custodian', 'vault.custodian'));
  if (!matches(vault.canary, CANARY)) e.push(problem('canary', 'vault.canary'));
  if (!Array.isArray(vault.answers)) return [...e, problem('answers', 'vault.answers')];
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const seen = new Set<string>();
  for (const [i, raw] of vault.answers.entries()) {
    const at = `vault.answers[${i}]`;
    const shape = closed(raw, ['taskId', 'revision', 'inputDigest', 'salt', 'expected', 'negativeControl'], at);
    if (shape.length) { e.push(...shape); continue; }
    const a = raw as HiddenAnswer;
    if (!matches(a.salt, SALT)) e.push(problem('salt', `${at}.salt`, 'at least 128 random bits as hex'));
    const bad = validateExpected(a.expected, `${at}.expected`);
    const control = closed(a.negativeControl, ['response', 'side'], `${at}.negativeControl`);
    if (!control.length) {
      const r: unknown = a.negativeControl.response, s: unknown = a.negativeControl.side;
      if (!isRecord(r) || typeof r.output !== 'string' || !oneOf(r.status, ['completed', 'refused', 'timeout', 'blocked', 'skipped'] as const) || !(s === null || isRecord(s))) control.push(problem('negative-control', `${at}.negativeControl`));
    }
    e.push(...bad, ...control);
    if (!isUint(a.revision) || !(a.inputDigest === null || matches(a.inputDigest, HEX64))) e.push(problem('answer', at));
    const t = byId.get(a.taskId);
    if (!t) { e.push(problem('unknown-task', at, a.taskId)); continue; }
    if (seen.has(a.taskId)) e.push(problem('duplicate-answer', at, a.taskId));
    seen.add(a.taskId);
    if (vault.custodian !== t.oracle.custodian) e.push(problem('wrong-custodian', a.taskId));
    if (a.revision !== t.oracle.revision) e.push(problem('stale-oracle', a.taskId, `vault r${a.revision}, manifest r${t.oracle.revision}`));
    if (a.inputDigest !== t.inputDigest) e.push(problem('stale-oracle', a.taskId, 'answer was made for a different input'));
    if (bad.length || control.length) continue;
    if (a.expected.kind !== 'refusal' && a.expected.kind !== t.outcomeType) e.push(problem('outcome-type-mismatch', a.taskId));
    if (commitAnswer(a) !== t.oracle.commitment) e.push(problem('commitment-mismatch', a.taskId, 'the answer or its tolerance changed after registration'));
    if (commitControl(a) !== t.oracle.negativeControl) e.push(problem('commitment-mismatch', a.taskId, 'the negative control changed after registration'));
    const c = judge(a.expected, a.negativeControl.response, a.negativeControl.side).outcome;
    if (c !== 'fail') e.push(problem('negative-control-not-rejected', a.taskId, c));
  }
  for (const id of byId.keys()) if (!seen.has(id)) e.push(problem('missing-answer', id));
  return e;
}

/** True when a path is inside a Git working tree, following links. */
export function insideGit(path: string): boolean {
  // The part that exists decides where the rest would be created.
  let dir = resolve(path);
  while (!existsSync(dir)) dir = dirname(dir);
  dir = realpathSync(dir);
  for (;;) {
    if (existsSync(join(dir, '.git'))) return true;
    const up = dirname(dir);
    if (up === dir) return false;
    dir = up;
  }
}

/** Reads a vault file, refusing one stored where a commit or an index could pick it up. */
export function loadVault(path: string, tasks: readonly TaskManifest[]): Vault {
  if (insideGit(path)) throw new EvaluationRefused([problem('vault-in-repository', 'vault', 'hidden answers must stay outside every Git checkout')]);
  let raw: unknown;
  try { raw = JSON.parse(readFileSync(path, 'utf8')); } catch { throw new EvaluationRefused([problem('unreadable', 'vault')]); }
  const e = validateVault(raw, tasks);
  if (e.length) throw new EvaluationRefused(e);
  return raw as Vault;
}

export const vaultDigest = (v: Vault): string => digest(JSON.parse(canonical(v)));
