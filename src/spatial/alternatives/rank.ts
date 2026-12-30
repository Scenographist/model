import { GOAL_UNIT, type Checked, type Goal } from './contract.ts';

/** Every goal as a loss: lower is better. */
const lossOf = (g: Goal, v: number) => (GOAL_UNIT[g.kind] === 'share' ? 1 - v : v);
export const loss = (goals: readonly Goal[], c: Checked) => goals.reduce((s, g) => s + (g.weight * lossOf(g, c.values[g.id]!)) / g.scale, 0);
export const better = (g: Goal, from: number, to: number) => lossOf(g, from) - lossOf(g, to);
const TIE = 1e-9;
export function dominates(goals: readonly Goal[], a: Checked, b: Checked): boolean {
  const d = goals.map((g) => better(g, b.values[g.id]!, a.values[g.id]!));
  return d.every((x) => x >= 0) && d.some((x) => x > TIE);
}
/** Those that nothing else beats on every goal, best weighted loss first, then by id. */
export function rank(goals: readonly Goal[], all: readonly Checked[]): Checked[] {
  const one = [...new Map(all.filter((c) => c.failures.length === 0).map((c) => [c.id, c])).values()];
  const front = one.filter((c) => !one.some((o) => dominates(goals, o, c)));
  const key = (c: Checked) => Math.round(loss(goals, c) / TIE);
  return front.sort((a, b) => key(a) - key(b) || (a.id < b.id ? -1 : 1));
}
