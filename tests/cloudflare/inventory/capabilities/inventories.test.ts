// Four readings of one made-up project: whole, incomplete, doubled and contradictory. Each kind of relation is in them.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { type AssignedResource, buildGraph, type Declaration, EDGE_KINDS, type Graph, type Observation } from '../../../../src/cloudflare/inventory/graph/index.ts';
import { scopeOf } from '../graph/support/fakes.ts';

interface Inventory { observations: Observation[]; nodes?: Record<string, string>; edges?: string[]; sameAs?: string; hidden?: string[] }
const FILE = JSON.parse(readFileSync(new URL('../../../../contracts/cloudflare/inventory/capabilities/inventories.json', import.meta.url), 'utf8')) as { resources: AssignedResource[]; declaration: Declaration; inventories: Record<string, Inventory> };
const build = (observations: readonly Observation[]): Graph => buildGraph({ scope: scopeOf({ resources: FILE.resources }), declaration: FILE.declaration, observations });
const names = (g: Graph): Record<string, string> => { const known = new Set([...FILE.resources.map((r) => r.alias), 'site']); return Object.fromEntries([...g.nodes.values()].filter((n) => known.has(n.alias)).map((n) => [n.alias, n.state])); };
const edges = (g: Graph): string[] => g.edges.filter((e) => e.kind !== 'owns').map((e) => `${g.nodes.get(e.from)!.alias} ${e.kind} ${g.nodes.get(e.to)!.alias}${e.label === null ? '' : ` as ${e.label}`}: ${e.state}`).sort();

for (const [name, i] of Object.entries(FILE.inventories)) {
  test(`${name}: every resource and relation has the state that was worked out by hand`, () => {
    const g = build(i.observations), want = i.sameAs ? FILE.inventories[i.sameAs]! : i;
    assert.deepEqual(names(g), want.nodes);
    assert.deepEqual(edges(g), [...want.edges!].sort());
    // The order of the answers never matters.
    assert.equal(build([...i.observations].reverse()).digest, g.digest);
    if (i.sameAs) assert.equal(g.digest, build(want.observations).digest, 'said twice is said once');
    for (const h of i.hidden ?? []) assert.ok(!JSON.stringify([...g.nodes.values(), g.edges]).includes(h));
  });
}

test('each kind of relation is covered, and an incomplete reading never confirms or denies one that it did not see', () => {
  const whole = build(FILE.inventories['complete']!.observations);
  assert.deepEqual([...new Set(whole.edges.map((e) => e.kind))].sort(), [...EDGE_KINDS].sort());
  for (let skip = 0; skip < FILE.inventories['complete']!.observations.length; skip++) {
    const less = build(FILE.inventories['complete']!.observations.filter((_, n) => n !== skip));
    // Without one answer there is less to say, but nothing is said to be gone or different.
    assert.deepEqual(edges(less).filter((l) => /: (absent|drifted)$/.test(l)), [], `without answer ${skip}`);
    assert.ok(!Object.values(names(less)).some((s) => s === 'absent' || s === 'drifted'), `without answer ${skip}`);
  }
});
