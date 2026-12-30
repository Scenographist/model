// The Python replay of shows (ml/src/scenographist_ml/dimensions/timeline) says it follows the product's playback engine. Here
// that engine plays the same random shows and has to send the same cues at the same ticks, and to end in the same state.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { productModules, SCENE_PACKAGES } from "../../../src/product/index.ts";
import { needsProduct, product } from "../../product/support.ts";

interface Input { kind: string; to?: number; zoneIds?: string[] }
interface Player {
  tick: number; pass: number; playing: boolean; held: string | null;
  events: { type: string; cueId?: string; tick: number; pass: number }[];
  advance(ticks: number): number; apply(input: Input): void; sample(): { trackId: string; value: number }[];
}
interface Row {
  score: unknown; until: number; sent: [string, number, number][]; values: Record<string, number>;
  events: { at: number; kind: string; to?: number; zones?: string[] }[];
  end: { tick: number; pass: number; playing: boolean; held: string | null };
}
const FILE = new URL("../../../contracts/experience/dimensions/timeline/product-trace.v1.json", import.meta.url);

test("the product's engine plays the same shows in the same way", needsProduct, async () => {
  const code = productModules(product(), SCENE_PACKAGES);
  const { Playback } = await code.load<{ Playback: new (score: unknown) => Player }>("shared/playback/engine.ts");
  const { readScore } = await code.load<{ readScore(raw: unknown): { status: string; score?: unknown } }>("shared/playback/score.ts");
  const rows = JSON.parse(readFileSync(FILE, "utf8")) as Row[];
  assert.ok(rows.length >= 60 && rows.reduce((n, r) => n + r.sent.length, 0) > 100);
  rows.forEach((row, i) => {
    const read = readScore(row.score);
    assert.equal(read.status, "ok", `show ${i}`);
    const p = new Playback(read.score);
    let wall = 0;
    for (const e of row.events) {
      p.advance(e.at - wall);
      wall = e.at;
      p.apply({ kind: e.kind, ...(e.to === undefined ? {} : { to: e.to }), ...(e.zones ? { zoneIds: e.zones } : {}) });
    }
    p.advance(row.until - wall);
    assert.deepEqual(p.events.filter((e) => e.type === "cue").map((e) => [e.cueId, e.tick, e.pass]), row.sent, `show ${i}`);
    assert.deepEqual({ tick: p.tick, pass: p.pass, playing: p.playing, held: p.held }, row.end, `show ${i}`);
    for (const { trackId, value } of p.sample()) assert.ok(Math.abs(value - row.values[trackId]!) < 1e-12, `show ${i}: ${trackId}`);
  });
});
