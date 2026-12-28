// The product's private evidence through the real Python process. Explicit opt-in, as in worker.integration.ts.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { NativeWorker } from "../../src/native/worker.ts";
import { digestOf } from "../../src/research/canonical.ts";
import { projectKnowledge, standingOf, type KnowledgePort } from "../../src/research/project-knowledge.ts";
import { project, ProjectionGate } from "../../src/research/projection.ts";
import { subjectOf } from "../../src/retrieval/corpus.ts";
import { EMBED_CAPABILITY, EmbedProcess } from "../../src/retrieval/embed-worker.ts";

const root = fileURLToPath(new URL("../../", import.meta.url)), python = process.env["SCENO_EMBED_PYTHON"]!;
const recorded = JSON.parse(readFileSync(root + "contracts/research/product-evidence.v1.json", "utf8"));
const answers = JSON.parse(readFileSync(root + "contracts/native-compute/capabilities/retrieval-embed.cases.v1.json", "utf8")).answers;
const profile = { id: "sceno-hash", revision: "1", sha256: digestOf({ ...JSON.parse(answers[0].reply).identity, build: `numpy ${process.env["SCENO_EMBED_NUMPY"]}` }) };
const NOW = Date.parse("2026-12-29T00:00:00Z"), code = (want: string) => (e: unknown) => (e as { code?: string }).code === want;

/** The real worker for one project, with the clock of this test. */
const program = (id: string) => `from scenographist_ml.ingest.store import ProjectionStore\nfrom scenographist_ml.retrieval.worker import hash_worker\nfrom scenographist_ml.protocol import serve\nserve(hash_worker("a", ${JSON.stringify(id)}, ProjectionStore(), now_ms=lambda: ${NOW}))`;

for (const { name, before, after } of recorded.events) test(name, async () => {
  const lives = name === "another use is withdrawn", scope = { project: before.search.projectId as string, use: before.search.use }, id = before.cited.item.id;
  let seen = before, starts = 0;
  const port: KnowledgePort = { standing: (p, e) => {
    if (p !== scope.project) return null;
    if (e !== id) return { version: 1, revision: 2, digest: before.cited.digest, until: null };
    try { return standingOf(seen.cited, seen.source, scope); } catch { return null; }
  } };
  const admission = { epoch: () => 4, check: () => ({ granted: true, epoch: 4, reason: "ok" }) };
  const make = () => {
    const k = projectKnowledge(before.search, { ...scope, port, classification: ["confidential"], license: () => "owner-supplied", clock: () => NOW });
    const { projection } = project(k.candidates, { project: scope.project, principal: "p", use: "embed", fixture: true, policy: { decide: () => ({ allow: true, reason: "ok" }) }, admission, records: k.records(() => ({ uses: ["embed"], expiresAt: NOW + 60_000 })), clock: () => NOW });
    const gate = new ProjectionGate({ admission, clock: () => NOW, drop() {} });
    gate.send(projection, () => 0);
    return { k, projection, allowed: (d: string | null) => gate.live(d ?? projection.digest) };
  };
  const embed = new EmbedProcess({ account: "a", project: scope.project, profile, epoch: () => 4, now: () => NOW, start: () => { starts++; return NativeWorker.start({ command: python, args: ["-s", "-B", "-c", program(scope.project)], cwd: root + "ml", env: { PYTHONPATH: root + "ml/src" }, runtime: { name: "sceno-hash", version: "1" }, evidence: ["computed"], capabilities: [EMBED_CAPABILITY], startMs: 10_000 }); } });
  try {
    const w = make(), work = { projection: () => w.projection, question: "How wide is the opening?", allowed: w.allowed };
    const first = await embed.embed(work);
    // While the process works.
    const running = embed.embed(work);
    await new Promise((r) => { setImmediate(r); });
    seen = after;
    if (lives) assert.equal((await running).vectors.size, 2);
    else {
      await assert.rejects(running, code("access-withdrawn"));
      await assert.rejects(embed.embed(work), code("access-withdrawn"), "nor afterwards, though the vectors were there");
      await embed.withdraw();
    }
    // A new process gets what is left, and nothing of the statement.
    const again = make(), gone = subjectOf(w.k.candidates.find((c) => w.k.statements.get(c.chunk.id)!.evidenceId === id)!.chunk);
    const made = await embed.embed({ ...work, projection: () => again.projection, allowed: again.allowed });
    assert.deepEqual([first.vectors.size, first.vectors.has(gone)], [2, true]);
    assert.deepEqual([made.vectors.size, made.vectors.has(gone), starts], lives ? [2, true, 1] : [1, false, 2]);
  } finally { await embed.close(); }
});
