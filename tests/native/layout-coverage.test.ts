// What the layout solver misses, and what a long list of layouts does to the set ranker (#341).
// scripts/layout-coverage.py tries every place of new small rooms with rules of its own. Its limits were written first.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const root = fileURLToPath(new URL('../../', import.meta.url)), folder = `${root}contracts/native-compute/fixtures/layout-coverage/`;
const read = <T>(name: string): T => JSON.parse(readFileSync(folder + name, 'utf8')) as T;
const program = ['release', 'debug'].map((p) => `${root}native/target/${p}/sceno-native`).find((p) => existsSync(p) && (!process.env.SCENO_NATIVE_PROFILE || p.includes(`/${process.env.SCENO_NATIVE_PROFILE}/`)));
const python = ['/usr/bin/python3', '/usr/local/bin/python3', '/opt/homebrew/bin/python3'].find(existsSync);
const skip = program ? (python ? false : 'no python3 on this machine') : 'native/target has no sceno-native; run "cargo build --locked" in native/';
interface Case { readonly id: string; readonly sampleSha256: string; readonly expected: string; readonly reachM: number; readonly leastMoveOfAnAllowedWrittenEditM: number }
interface Correction { readonly id: string; readonly sampleSha256: string; readonly labelStays: string; readonly answerForThisRequest: string; readonly class: string }
interface Said { readonly limitsHeld: Record<string, boolean>; readonly reported: readonly { readonly solverNow: string; readonly proof: string }[]; readonly rooms: Record<string, { readonly withAnAnswer: number; readonly answered: { readonly planner: number }; readonly confirmed: number; readonly asked: number }>; readonly lists: readonly { readonly size: number; readonly v1: string; readonly of: number; readonly chunkWinners: { readonly kept: number } }[] }

test('each of the ten reported cases has one correction, and its label is not changed', () => {
  const { cases } = read<{ cases: readonly Case[] }>('cases.v1.json'), { corrections } = read<{ corrections: readonly Correction[] }>('corrections.v1.json');
  assert.deepEqual(corrections.map((c) => [c.id, c.sampleSha256, c.labelStays]), cases.map((c) => [c.id, c.sampleSha256, c.expected]));
  assert.equal(new Set(cases.map((c) => c.id)).size, 10);
  for (const c of corrections) assert.deepEqual([c.answerForThisRequest, c.class], ['none', 'incorrect-expected-label']);
  // Every written edit that is allowed goes further than the request permits.
  for (const c of cases) assert.ok(c.leastMoveOfAnAllowedWrittenEditM > c.reachM, c.id);
});

test('no layout breaks a rule, no proof denies a place, and two passes give the scores of one', { skip }, async () => {
  // It ends with an error if a limit of the manifest is missed.
  const run = async (parts: string) => JSON.parse((await promisify(execFile)(python!, ['-B', `${root}scripts/layout-coverage.py`, '--offline', '--program', program!, '--parts', parts], { cwd: root, maxBuffer: 1 << 24 })).stdout) as Said;
  const [a, b] = await Promise.all([run('rooms'), run('cases,lists')]), said: Said = { ...b, rooms: a.rooms, limitsHeld: { ...a.limitsHeld, ...b.limitsHeld } };
  assert.deepEqual(said.limitsHeld, { brokenLayouts: true, deniedPlaces: true, alignedRecallFullBudget: true, twoPassDifferentScores: true });
  assert.deepEqual(said.reported.map((r) => r.solverNow).sort(), [...Array<string>(2).fill('alternatives'), ...Array<string>(8).fill('infeasible')]);
  for (const [name, r] of Object.entries(said.rooms)) assert.deepEqual([r.answered.planner, r.confirmed], [r.withAnAnswer, r.asked], name);
  assert.deepEqual(said.lists.map((l) => [l.size, l.v1]), [1, 16, 63, 64, 65, 128, 1024].map((n) => [n, n > 64 ? 'LIMIT_REFUSED' : 'answers']));
  // The reason why winners of chunks may not stand in for the list.
  assert.ok(said.lists.some((l) => l.chunkWinners.kept < l.of));
});
