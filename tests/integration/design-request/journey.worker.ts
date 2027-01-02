// @ts-nocheck: this file is copied into a throwaway checkout of the product and runs there, in its test Worker.
// The route, the accounts, the database, the scene's Durable Object and the credit tables are the product's own.
// The model service is the real process of this repository, behind the binding MODEL_PROCESS. Its model is a script.
import { env } from "cloudflare:test";
import { beforeEach, expect, it, vi } from "vitest";
import { createApp } from "../index";
import { firstPartyCommandModel } from "../services/modelService";
import { json, registerUser, requestAs, resetDatabase } from "./helpers";
import { createScene, edit, getScene, primitive } from "./scene-fixtures";
import given from "./journey.fixture.json";

const { text: SENTENCE, metres } = given.request, NOW = given.now, KEY = Uint8Array.from(given.keyHex.match(/../g), (h) => parseInt(h, 16));
const bridge = (path, body = {}) => env.MODEL_PROCESS.fetch(new Request(`https://bridge${path}`, { method: "POST", body: JSON.stringify(body) }));
let user, scene, asked, lose;

/** The service process stands still in time, so the client gets that time, and only while it asks. */
const service = {
  keyId: "k1", key: KEY, model: given.model, accepts: "fixture", budget: { maxInputTokens: 32_000, maxOutputTokens: 512, maxWallMs: 30_000, maxMemoryBytes: 8192 },
  async fetch(r) {
    asked++;
    const reply = await env.MODEL_PROCESS.fetch(r);
    if (lose) { await reply.text(); throw new Error("the reply was lost"); }
    return reply;
  },
};
const model = async (...a) => { const real = Date.now; Date.now = () => NOW; try { return await firstPartyCommandModel(service)(...a); } finally { Date.now = real; } };
const app = createApp(undefined, {}, model);
const call = (path, body, who = user, over = env) => app.fetch(new Request(`https://example.com${path}`, { ...json("POST", body), headers: { "content-type": "application/json", ...(who && { Cookie: who.cookie }) } }), over);

const propose = async (over = {}) => {
  const r = await call(`/api/scenes/${scene.id}/commands/propose`, { instruction: over.sentence ?? SENTENCE }, over.who ?? user);
  return { status: r.status, body: await r.json() };
};
const guard = () => ({ operationId: crypto.randomUUID(), baseRevision: scene.revision });
const apply = (calls, g, over = {}) => call(`/api/scenes/${scene.id}/commands/apply`, { instruction: SENTENCE, calls, ...(g && { guard: g }) }, over.who === undefined ? user : over.who, over.env);
const undo = (id, over = {}) => call(`/api/commands/${id}/undo`, {}, over.who ?? user, over.env);
const publish = async (over = {}) => { expect((await bridge("/test/publish", { scene: await getScene(user, scene.id), ...over })).status).toBe(200); };

const rows = async (sql, ...args) => (await env.DB.prepare(sql).bind(...args).all()).results;
/** Everything that could show a second effect. */
const books = async () => ({
  // A take writes a pointer to itself into the scene, so only what the rail wrote counts as an edit.
  batches: (await (await requestAs(user, `/api/scenes/${scene.id}/ops?since=0`)).json()).filter((e) => e.source === "rail").map((e) => e.revision),
  commands: (await rows("SELECT id, undone_at IS NOT NULL AS undone, credits_charged FROM scene_commands ORDER BY id")),
  takes: (await rows("SELECT COUNT(*) AS n FROM takes WHERE scene_id = ?", scene.id))[0].n,
  jobs: await rows("SELECT id, cost_credits FROM generation_jobs ORDER BY id"),
  wallet: await rows("SELECT * FROM workspace_credit_wallets"), held: await rows("SELECT * FROM workspace_credit_reservations"),
  published: (await rows("SELECT COUNT(*) AS n FROM export_packages"))[0].n,
});
/** All that a person sees of the scene. Which take is the current one is no part of it. */
const content = async () => { const { revision: _r, settings: { takes: _t, ...settings }, ...s } = await getScene(user, scene.id); return JSON.stringify({ ...s, settings, objects: s.objects.map(({ provenance: _p, ...o }) => o) }); };
const at = (s, id) => s.objects.find((o) => o.id === id);
/** Measured here and not by anything that chose the edit. Both stand square to the room. */
const gap = (s) => { const [a, b] = [at(s, "pillar"), at(s, "case")], d = (k, w) => Math.abs(a.position[k] - b.position[k]) - (a.size[w] + b.size[w]) / 2; return Math.max(d("x", "width"), d("z", "depth")); };

/** The power goes at one statement: it runs or not, and after it nothing of this request reaches the database or the scene. */
function dying(pattern, when) {
  let dead = false;
  const gone = () => { throw new Error("the process ended"); };
  const DB = {
    prepare(sql) {
      if (dead) gone();
      const real = env.DB.prepare(sql);
      if (!pattern.test(sql)) return real;
      const end = (s) => async (...a) => { if (when === "after") await s.run(...a); dead = true; gone(); };
      const wrap = (s) => ({ bind: (...a) => wrap(s.bind(...a)), run: end(s), first: end(s), all: end(s) });
      return wrap(real);
    },
    batch(list) { return dead ? gone() : env.DB.batch(list); },
  };
  const SCENE_GRAPH = new Proxy(env.SCENE_GRAPH, { get: (t, k) => (dead ? gone() : typeof t[k] === "function" ? t[k].bind(t) : t[k]) });
  return { env: { ...env, DB, SCENE_GRAPH }, died: () => dead };
}

beforeEach(async () => {
  await expect(env.AI.run()).rejects.toThrow("Live Workers AI is disabled in tests");
  await resetDatabase();
  vi.restoreAllMocks();
  delete env.MESHY_API_KEY;
  asked = 0; lose = false;
  user = await registerUser("journey@example.test");
  scene = await createScene(user, { discipline: "stage", bounds: { width: 20, depth: 20, height: 6 } });
  const { pillar, case: box } = given.scene, one = { width: 1, depth: 1, height: 1 };
  const made = await edit(user, scene.id, [
    { type: "add", object: primitive("column", "pillar", { size: { ...one, height: 3 }, position: { x: pillar.x, y: 1.5, z: pillar.z }, locked: true }) },
    { type: "add", object: primitive("platform", "case", { size: one, position: box }) },
    { type: "add", object: primitive("platform", "plinth-a", { size: one, position: { x: -5, y: 0.5, z: 0 } }) },
  ]);
  if (made.status !== 200) throw new Error(await made.text());
  await env.DB.prepare("INSERT INTO workspace_credit_wallets (user_id, funded_microcredits) VALUES (?, 5000000)").bind(user.id).run();
  scene = await getScene(user, scene.id);
  expect((await bridge("/test/start")).status).toBe(200);
  await publish();
});

const planned = async () => {
  const { status, body } = await propose();
  if (status !== 200) throw new Error(`${status} ${JSON.stringify(body)} ${await (await bridge("/test/last")).text()}`);
  expect(body.rows).toHaveLength(1);
  expect(body.rows[0]).toMatchObject({ kind: "operation", objectId: "case", credits: 0 });
  return body.rows[0].call;
};

it("whole: asked, shown, applied after a yes, and taken back", async () => {
  const before = await books(), was = await content();
  expect(gap(scene)).toBeCloseTo(0.5, 6);
  const move = await planned();
  expect([await books(), await content()]).toEqual([before, was]);
  const g = guard(), first = await apply([move], g);
  expect(first.status).toBe(201);
  const { command } = await first.json(), after = await getScene(user, scene.id);
  expect(gap(after)).toBeGreaterThanOrEqual(metres - 1e-6);
  expect(Math.hypot(at(after, "case").position.x - 5.5, at(after, "case").position.z - 4)).toBeLessThan(0.52);
  for (const id of ["pillar", "plinth-a"]) expect(at(after, id)).toEqual(at(scene, id));
  expect(command.batchRevision).toBe(scene.revision + 1);
  const done = await books();
  expect([done.batches.length, done.commands.length, done.takes, done.jobs, done.wallet, done.held]).toEqual([before.batches.length + 1, 1, before.takes + 1, [], before.wallet, []]);
  expect(await rows("SELECT instruction, batch_revision, credits_charged FROM scene_commands")).toEqual([{ instruction: SENTENCE, batch_revision: scene.revision + 1, credits_charged: 0 }]);
  expect((await undo(command.id)).status).toBe(200);
  expect(await content()).toBe(was);
  const end = await books();
  expect((await undo(command.id)).status).toBe(409);
  expect(await books()).toEqual(end);
  expect([end.batches.length, end.commands[0].undone, end.published]).toEqual([before.batches.length + 2, 1, 0]);
});

it("the same yes sent again, and four times at once, has one effect", async () => {
  const move = await planned(), g = guard(), before = await books();
  const all = await Promise.all([0, 1, 2, 3].map(() => apply([move], g)));
  expect(all.map((r) => r.status).sort()).toEqual([200, 200, 200, 201]);
  expect((await (await apply([move], g)).json()).replayed).toBe(true);
  const after = await books();
  expect([after.batches.length, after.commands.length, after.takes]).toEqual([before.batches.length + 1, 1, before.takes + 1]);
});

it("undo sent twice at once has one effect", async () => {
  const move = await planned(), { command } = await (await apply([move], guard())).json(), was = await books();
  expect((await Promise.all([undo(command.id), undo(command.id)])).map((r) => r.status)).toContain(200);
  expect((await books()).batches.length).toBe(was.batches.length + 1);
  expect(gap(await getScene(user, scene.id))).toBeCloseTo(0.5, 6);
});

it("a paid row beside the move is charged once, however often the yes arrives", async () => {
  const move = await planned();
  env.MESHY_API_KEY = "fake";
  const sent = vi.spyOn(env.GENERATION_QUEUE, "send").mockResolvedValue(undefined);
  const calls = [move, { tool: "regenerate", input: { id: "plinth-a", quality: "draft" } }], g = guard();
  const all = await Promise.all([apply(calls, g), apply(calls, g)]);
  expect(all.map((r) => r.status).sort()).toEqual([200, 201]);
  expect((await apply(calls, g)).status).toBe(200);
  const { jobs, commands, batches } = await books();
  expect([jobs.length, commands.length, commands[0].credits_charged === jobs[0].cost_credits, sent.mock.calls.length]).toEqual([1, 1, true, 1]);
  expect(batches).toHaveLength(1);
});

/** Before a yes there is nothing to repeat: a new question is asked, and nothing was written. */
const nothing = async (act, status, word) => {
  const before = await books(), was = await content(), r = await act();
  expect(r.status).toBe(status);
  expect([await books(), await content()]).toEqual([before, was]);
  if (word !== undefined) expect((await (await bridge("/test/last")).json()).reason).toBe(word);
};
it("the reply is lost", async () => { lose = true; await nothing(() => propose(), 503, null); lose = false; await planned(); });
for (const die of given.deaths) it(`the service dies: ${die}`, async () => {
  await bridge("/test/start", { die });
  await nothing(() => propose(), 503);
  // It comes back on the same files, and the person asks once more.
  await bridge("/test/restart");
  await publish();
  const move = await planned();
  expect((await apply([move], guard())).status).toBe(201);
  expect((await books()).batches).toHaveLength(1);
});
it("the right to use the scene is gone", async () => { await publish({ permission: null }); await nothing(() => propose(), 503, "NOT_PERMITTED"); });
it("a reference is withdrawn", async () => { await publish({ withdrawn: true }); await nothing(() => propose(), 503, "CONTEXT_WITHDRAWN"); });
it("the scene is newer than what the service sees", async () => {
  expect((await edit(user, scene.id, [{ type: "move", id: "plinth-a", position: { x: -6, y: 0.5, z: 0 } }])).status).toBe(200);
  await nothing(() => propose(), 503, "STALE_REVISION");
});
it("nobody reads another sentence", async () => { await nothing(() => propose({ sentence: "Make it feel lighter." }), 503, "REQUEST_NOT_READ"); });
it("another account gets nothing and asks nobody", async () => {
  const other = await registerUser("other@example.test"), move = await planned(), n = asked;
  await nothing(() => propose({ who: other }), 404);
  expect(asked).toBe(n);
  await nothing(() => apply([move], guard(), { who: other }), 404);
  await nothing(() => apply([move], guard(), { who: null }), 401);
  const { command } = await (await apply([move], guard())).json();
  await nothing(() => undo(command.id, { who: other }), 404);
});
it("the session ends between the preview and the yes", async () => {
  const move = await planned();
  await env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(user.id).run();
  expect((await apply([move], guard())).status).toBe(401);
  expect(await rows("SELECT id FROM scene_commands")).toEqual([]);
});
for (const [what, op] of [["moved", { type: "move", id: "plinth-a", position: { x: -6, y: 0.5, z: 0 } }], ["locked", { type: "set locked", id: "case", locked: true }], ["removed", { type: "remove", id: "case" }]])
  it(`something is ${what} between the preview and the yes`, async () => {
    const move = await planned(), g = guard();
    expect((await edit(user, scene.id, [op])).status).toBe(200);
    await nothing(() => apply([move], g), 409);
  });
it("a later edit of the same thing is kept, and the undo is refused as a whole", async () => {
  const move = await planned(), { command } = await (await apply([move], guard())).json();
  expect((await edit(user, scene.id, [{ type: "move", id: "case", position: { x: 0, y: 0.5, z: -5 } }])).status).toBe(200);
  await nothing(() => undo(command.id), 409);
});

for (const [name, pattern, when, takes] of [
  ["before the scene is written", /^SELECT c\.\*, t\.name/, "after", 1], ["between the scene and its receipt", /INSERT INTO scene_commands/, "before", 1], ["after the receipt", /INSERT INTO scene_commands/, "after", 0],
  ["before the take", /INSERT INTO takes/, "before", 0], ["after the take", /UPDATE scene_commands SET take_id/, "before", 1],
]) it(`the product dies while it applies, ${name}`, async () => {
  const move = await planned(), g = guard(), before = await books(), d = dying(pattern, when);
  expect((await apply([move], g, { env: d.env })).status).toBeGreaterThanOrEqual(500);
  expect(d.died()).toBe(true);
  const again = await apply([move], g), after = await books();
  expect([200, 201]).toContain(again.status);
  expect([after.batches.length, after.commands.length]).toEqual([before.batches.length + 1, 1]);
  expect(gap(await getScene(user, scene.id))).toBeGreaterThanOrEqual(metres - 1e-6);
  // Known: with the receipt written and the take not, the take never comes. The edit and its undo are whole.
  expect(after.takes - before.takes).toBe(takes);
  // The receipt is enough to take it back.
  expect((await undo((await again.json()).command.id)).status).toBe(200);
  expect(gap(await getScene(user, scene.id))).toBeCloseTo(0.5, 6);
});
for (const [name, pattern, when] of [["after it was claimed", /SET undone_at = (?!NULL)/, "after"], ["between the scene and its receipt", /SET undo_revision/, "before"]])
  it(`the product dies while it takes back, ${name}`, async () => {
    const move = await planned(), { command } = await (await apply([move], guard())).json(), before = await books(), d = dying(pattern, when);
    expect((await undo(command.id, { env: d.env })).status).toBeGreaterThanOrEqual(500);
    expect(d.died()).toBe(true);
    const again = await undo(command.id), after = await books(), g = gap(await getScene(user, scene.id));
    expect([200, 409]).toContain(again.status);
    expect(after.batches.length).toBe(before.batches.length + 1);
    expect(g).toBeCloseTo(0.5, 6);
  });
