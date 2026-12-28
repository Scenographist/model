// What a scene context costs: measure-scene-context.ts, with SCENO_PRODUCT_PATH set. All data is made up.
import { digestOf, sha256 } from "../src/research/canonical.ts";
import type { ProjectionItem } from "../src/research/projection.ts";
import { contextLine, sceneContext, type ContextPorts } from "../src/scene/context/index.ts";
import type { SceneQuery } from "../src/scene/query/index.ts";
import { records } from "../tests/scene/graph/support.ts";
import { assistant } from "../tests/scene/query/support.ts";

const { engine } = await assistant(records()), base = { principal: "reader-1", projectId: "project-1", sceneId: "scene-1", revision: { of: "live", number: null } };
const query: SceneQuery = { kind: "distance", between: [{ id: "plinth-a" }, { id: "plinth-b" }], measure: "centres" };
const items = Array.from({ length: 5_000 }, (_, i): ProjectionItem => { const text = `Synthetic note ${i}: a ${i % 7 ? "wall" : "plinth"} needs a clear walkway of ${i} units, seen from the ${i % 3 ? "stage" : "gallery"}. ${"More words. ".repeat(20)}`; return { id: `c_${sha256(`${i}`).slice(0, 32)}`, subject: sha256(`s${i}`), kind: "claim", canonicalId: `wave:${i}`, revision: "1", locator: { source: `wave:${i}`, startLine: 1, endLine: 1, revision: "r" }, text, textSha256: sha256(text), sources: [sha256("f")], corrections: [], license: "CC0-1.0", classification: ["public"], conflictGroup: null, verification: "unverified", expiresAt: 9_000_000_000_000 }; });
const round = (n: number) => Math.round(n * 10) / 10, at = (v: number[], s: number) => round([...v].sort((a, b) => a - b)[Math.min(v.length - 1, Math.floor(v.length * s))]!);
async function time(n: number, run: () => unknown) { await run(); const out: number[] = []; for (let i = 0; i < n; i++) { const t = performance.now(); await run(); out.push(performance.now() - t); } return { p50: at(out, 0.5), p95: at(out, 0.95) }; }
const ports = (count: number): ContextPorts => { const own = items.slice(0, count), body = { schema: "sceno.model.research-projection/v1" as const, fixture: true, project: "project-1", use: "cite" as const, epoch: 1, issuedAt: 0, expiresAt: 9_000_000_000_000, items: own }; return { scene: engine, research: { projection: { ...body, digest: digestOf(body) }, partly: new Set<string>(), live: () => true }, epoch: () => 1, now: () => Date.now() }; };

const ms: Record<string, unknown> = { oneSceneQueryAlone: await time(60, () => engine.answer({ ...base, ask: { query } })) }, sizes: Record<string, unknown> = {};
for (const count of [0, 100, 1_000, 5_000]) {
  const p = ports(count), ask = { ...base, purpose: "plan", text: "Which walkway does a plinth need", locale: "en", queries: [query] } as const;
  ms[`contextWith${count}Records`] = await time(count > 1_000 ? 15 : 40, () => sceneContext(p, ask));
  const r = await sceneContext(p, ask);
  if (r.status === "ready") sizes[count] = { items: r.context.items.length, characters: contextLine(r.context).length, leftOut: r.context.missing.filter((m) => m.code === "over-budget").map((m) => m.count) };
}
console.log(JSON.stringify({ node: process.version, ms, sizes }, null, 1));
