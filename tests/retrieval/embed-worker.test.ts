import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Refusal } from "../../src/core/refusal.ts";
import type { Ask, Reply } from "../../src/native/worker.ts";
import type { Projection } from "../../src/research/projection.ts";
import { EmbedProcess, type EmbedProcessOptions } from "../../src/retrieval/embed-worker.ts";

// The process is a stand-in that gives the shared answer. worker.integration.ts runs the real one.
const file = JSON.parse(readFileSync(new URL("../../contracts/native-compute/capabilities/retrieval-embed.cases.v1.json", import.meta.url), "utf8")) as { projection: string; identity: string; answers: { reply: string; buffers: Record<string, string> }[] };
const projection = JSON.parse(file.projection) as Projection, question = "Prüfstück lamp";
const reply = (change: Partial<{ text: string; status: string; code: string; dtype: string }> = {}): Reply => {
  const { reply: text, buffers } = file.answers[0]!, status = change.status ?? "completed", done = status === "completed";
  return { requestSha256: "", response: { status, output: done ? { text: change.text ?? text } : null, error: done ? null : { code: change.code, message: "no" } },
    tensors: done ? Object.entries(buffers).map(([name, hex]) => { const data = new Uint8Array(Buffer.from(hex, "hex")); return { name, dtype: change.dtype ?? "f32", shape: [data.length / 256, 64], data }; }) : [] } as unknown as Reply;
};
/** `answer` runs in the middle of the work. */
function setup(answer: (n: number) => Reply | Promise<Reply> = () => reply(), over: Partial<EmbedProcessOptions> = {}) {
  const state = { epoch: 4, now: 1000, log: [] as string[], asked: [] as Ask[] };
  const p = new EmbedProcess({
    start: () => { state.log.push("start"); return Promise.resolve({ problem: null, close: async () => { state.log.push("end"); }, ask: async (a: Ask) => { state.log.push("ask"); return answer(state.asked.push(a)); } }); },
    account: "a", project: "synthetic", profile: { id: "sceno-hash", revision: "1", sha256: file.identity }, epoch: () => state.epoch, now: () => state.now, ...over,
  });
  const work = (allowed: () => boolean = () => true) => ({ question, projection: () => { state.log.push("read"); return projection; }, allowed: () => { state.log.push("allowed?"); return allowed(); } });
  return { p, state, work };
}
const code = (want: string) => (e: unknown) => (e as { code?: string }).code === want;

test("rights are asked for before the texts are read, before they are sent and before a vector is given out", async () => {
  const { p, state, work } = setup();
  const made = await p.embed(work());
  assert.equal(made.vectors.size, 3);
  assert.deepEqual(state.log, ["allowed?", "allowed?", "read", "start", "allowed?", "ask", "allowed?", "allowed?"]);
  // Without the right nothing is read and nothing is started.
  const none = setup();
  await assert.rejects(none.p.embed(none.work(() => false)), code("access-withdrawn"));
  assert.deepEqual(none.state.log, ["allowed?"]);
  // It is lost after the texts were read: they are not sent, and the process ends.
  for (const [no, sent] of [[3, 0], [4, 1], [5, 1]] as const) {
    const lost = setup();
    let n = 0;
    await assert.rejects(lost.p.embed(lost.work(() => ++n < no)), code("access-withdrawn"));
    assert.equal(lost.state.asked.length, sent);
    assert.equal(lost.state.log.at(-1), "end");
  }
});

test("a withdrawal in the middle ends the process and gives nothing out, and the next request starts anew", async () => {
  let during = () => {};
  const { p, state, work } = setup(() => { during(); return reply(); });
  const all: Promise<void>[] = [];
  during = () => { during = () => {}; all.push(p.withdraw()); };
  await assert.rejects(p.embed(work()), code("access-withdrawn"));
  await Promise.all(all);
  assert.equal((await p.embed(work())).vectors.size, 3);
  assert.deepEqual(state.log.filter((l) => l === "start" || l === "end"), ["start", "end", "start"]);
  // The end of a process looks like a withdrawal only when there was one.
  const broken = setup(() => { throw new Refusal("WORKER_ENDED", "gone"); });
  await assert.rejects(broken.p.embed(broken.work()), code("WORKER_ENDED"));
  assert.equal(broken.state.log.at(-1), "end");
  await p.close();
});

test("a new epoch and the end of a right count while the work goes on", async () => {
  for (const [change, want] of [[(s: { epoch: number }) => { s.epoch = 5; }, "access-withdrawn"], [(s: { now: number }) => { s.now = projection.expiresAt; }, "rights-expired"], [(s: { now: number }) => { s.now = projection.issuedAt - 1; }, "rights-expired"]] as const) {
    const { p, state, work } = setup(() => { change(state); return reply(); });
    await assert.rejects(p.embed(work()), code(want));
    assert.equal(state.log.at(-1), "end");
  }
});

test("a refusal by the worker keeps the process, and an answer that is wrong ends it", async () => {
  const no = setup((n) => (n === 1 ? reply({ status: "refused", code: "PROFILE_NOT_SERVED" }) : reply()));
  await assert.rejects(no.p.embed(no.work()), code("PROFILE_NOT_SERVED"));
  assert.equal((await no.p.embed(no.work())).vectors.size, 3);
  assert.equal(no.state.log.filter((l) => l === "start").length, 1);
  await no.p.close();
  for (const [bad, want] of [[reply({ text: "{}" }), "embed-reply"], [reply({ dtype: "f16" }), "embedding-shape"]] as const) {
    const { p, state, work } = setup(() => bad);
    await assert.rejects(p.embed(work()), code(want));
    assert.equal(state.log.at(-1), "end");
  }
});

test("the process ends when nobody asks, and when the right to its vectors runs out", async () => {
  const wait = () => new Promise((r) => { setTimeout(r, 60); });
  const idle = setup(() => reply(), { idleMs: 20 });
  await idle.p.embed(idle.work());
  await wait();
  assert.equal(idle.state.log.at(-1), "end");
  const expiring = setup(() => { expiring.state.now = projection.expiresAt - 20; return reply(); });
  await expiring.p.embed(expiring.work());
  await wait();
  assert.equal(expiring.state.log.at(-1), "end");
});

test("two withdrawals at once both wait for the end of the process", async () => {
  let gone = false;
  const p = new EmbedProcess({ start: async () => ({ problem: null, ask: async () => reply(), close: async () => { await new Promise((r) => { setTimeout(r, 20); }); gone = true; } }), account: "a", project: "synthetic", profile: { id: "sceno-hash", revision: "1", sha256: file.identity }, epoch: () => 4, now: () => 1000 });
  await p.embed({ allowed: () => true, projection: () => projection, question });
  void p.withdraw();
  await p.withdraw();
  assert.equal(gone, true);
});

test("requests wait for each other", async () => {
  let running = 0, most = 0;
  const { p, work } = setup(async () => { most = Math.max(most, ++running); await new Promise((r) => { setImmediate(r); }); running--; return reply(); });
  await Promise.all([p.embed(work()), p.embed(work()), p.embed(work())]);
  assert.equal(most, 1);
  await p.close();
});

test("withdrawal cancels work already queued even if a new request is later allowed", async () => {
  let release!: () => void, entered!: () => void;
  const ready = new Promise<void>((done) => { entered = done; });
  const parked = new Promise<void>((done) => { release = done; });
  const { p, state, work } = setup(async (n) => { if (n === 1) { entered(); await parked; } return reply(); });
  const running = p.embed(work());
  await ready;
  const queued = p.embed(work());
  const refused = Promise.all([assert.rejects(running, code("access-withdrawn")), assert.rejects(queued, code("access-withdrawn"))]);
  await p.withdraw();
  release();
  await refused;
  assert.equal(state.log.filter((event) => event === "read").length, 1);
  assert.equal((await p.embed(work())).vectors.size, 3);
  await p.close();
});
