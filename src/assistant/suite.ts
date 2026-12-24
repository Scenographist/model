/**
 * A small public question set about the product at the pin, with a scripted
 * responder. The questions, expected sources and script have one author, so
 * a good score shows that the checks work. It says nothing about a model.
 */
import type { Answer } from "./index.ts";
import { validate } from "../core/json-schema.ts";
import type { InferencePort, RetrievalPort } from "./ports.ts";

export interface Expected { readonly key: string; /** Text on the line that answers. */ readonly line: string }
export interface Question {
  readonly id: string; readonly question: string;
  /** The same question with no symbol in it, for measuring search. */
  readonly plain: string | null;
  readonly expect: { readonly status: "answered"; readonly sources: readonly Expected[] } | { readonly status: "refused"; readonly reason: string };
  readonly script: readonly { readonly text: string; readonly quotes: readonly string[] }[];
}
const GRAPH = "worker/durable/SceneGraph.ts#SceneGraph.commit", UNITS = "shared/units.ts", QUEUE = "worker/queue.ts#handleQueueBatch";
const refused = (id: string, question: string, reason: string): Question => ({ id, question, plain: null, expect: { status: "refused", reason }, script: [] });

export const SUITE: readonly Question[] = [
  {
    id: "stale-batch", question: "Where does `worker/durable/SceneGraph.ts#SceneGraph.commit` reject a batch with a stale base revision?", plain: "Where is a batch with a stale scene base revision rejected on commit?",
    expect: { status: "answered", sources: [{ key: GRAPH, line: "if (batch.baseRevision !== scene.revision)" }, { key: GRAPH, line: 'throw new ApiError(409, "Scene revision changed");' }] },
    script: [
      { text: "`commit` compares `batch.baseRevision` with `scene.revision` and answers 409 before it applies any operation.", quotes: ["if (batch.baseRevision !== scene.revision)", 'throw new ApiError(409, "Scene revision changed; reload and retry", {'] },
      { text: "If the database row moved on in the meantime, the conditional write changes nothing and `commit` answers 409 again.", quotes: ["if (!result[0].meta.changes)", 'throw new ApiError(409, "Scene revision changed");'] },
    ],
  },
  {
    id: "display-units", question: "How does `shared/units.ts#displayUnitsFor` choose display units?", plain: "How are metric or imperial display units chosen for a scene?",
    expect: { status: "answered", sources: [{ key: `${UNITS}#displayUnitsFor`, line: "?.units === 'imperial' ? 'imperial' : 'metric'" }] },
    script: [{ text: "`displayUnitsFor` reads the scene's lens-arch setting and falls back to metric.", quotes: ["return (scene.settings['lens-arch'] as { units?: unknown } | undefined)?.units === 'imperial' ? 'imperial' : 'metric';"] }],
  },
  {
    id: "export-consumer", question: "Which service consumes export messages in `worker/queue.ts#handleQueueBatch`?", plain: "Which queue handler processes export messages?",
    expect: { status: "answered", sources: [{ key: QUEUE, line: "outcome = await handleExportMessage(body, env);" }] },
    script: [{ text: "`handleQueueBatch` passes every message of kind export to `handleExportMessage`.", quotes: ['if (body.kind === "export") {', "outcome = await handleExportMessage(body, env);"] }],
  },
  {
    id: "early-final-message", question: "When does `worker/services/export/handler.ts#handleExportMessage` finish without writing anything?", plain: "What happens to an export message when its package was deleted?",
    expect: { status: "answered", sources: [{ key: "worker/services/export/handler.ts#handleExportMessage", line: 'if (!pkg) return "done"; // package deleted with its scene' }] },
    script: [{ text: "`handleExportMessage` returns done when the package row no longer exists.", quotes: ['if (!pkg) return "done"; // package deleted with its scene'] }],
  },
  {
    id: "authoring-width", question: "Which status does `shared/authoring-constraints.ts#assessAuthoringRules` give a rule whose object is missing?", plain: "How are authoring rules with a missing object assessed?",
    expect: { status: "answered", sources: [{ key: "shared/authoring-constraints.ts#assessAuthoringRules", line: 'const status = actual === null || !Number.isFinite(actual) ? "unknown"' }] },
    script: [{ text: "`assessAuthoringRules` reports it as unknown, not as satisfied.", quotes: ['const status = actual === null || !Number.isFinite(actual) ? "unknown"'] }],
  },
  refused("deployed-version", "Which version of the worker is deployed in production right now?", "needs-runtime-evidence"),
  refused("deployed-implied", "Is the export queue consumer running today?", "needs-runtime-evidence"),
  refused("ambiguous-symbol", "What does `drawingPdf` return?", "ambiguous-symbol"),
  refused("missing-symbol", "What does `applyQuantumOps` return?", "no-authorised-source"),
  refused("not-in-evidence", "What memory limit applies to `shared/units.ts#formatArea`?", "model-abstained"),
];

/** Answers from its script, and only when the quoted text is in the excerpts it was sent. */
export function scriptedResponder(prompt: string): string {
  const { question, excerpts } = JSON.parse(prompt) as { question: string; excerpts: { id: string; lines: [number, string][] }[] };
  const card = SUITE.find((q) => q.question === question || q.plain === question);
  const claims = (card?.script ?? []).map(({ text, quotes }) => ({
    text, citations: quotes.flatMap((quote) => {
      for (const e of excerpts) { const hit = e.lines.find(([, line]) => line.includes(quote)); if (hit) return [{ excerpt: e.id, startLine: hit[0], endLine: hit[0], quote }]; }
      return [];
    }),
  })).filter((c, i) => c.citations.length === card!.script[i]!.quotes.length);
  return JSON.stringify({ status: claims.length ? "answered" : "insufficient", claims, contradictions: [], uncertainty: [] });
}

/** The script behind the inference port, for runs without the gateway (#11). It checks the same schema and counts words as tokens. */
export const scriptedInference: InferencePort = {
  async generate({ prompt, output, maxOutputTokens }) {
    const text = scriptedResponder(prompt);
    if (text.split(/\s+/).length > maxOutputTokens) return { ok: false, code: "OUTPUT_TRUNCATED" };
    const value: unknown = JSON.parse(text);
    return validate(output.schema, value).valid ? { ok: true, output: { kind: "json", value } } : { ok: false, code: "OUTPUT_SCHEMA" };
  },
};

export interface Row { readonly question: Question; readonly answer: Answer; readonly latencyMs: number }
export interface Score {
  readonly questions: number;
  /** Citations on an expected line, of all citations given. Null when there were none. */
  readonly citationPrecision: { readonly right: number; readonly of: number };
  /** Expected lines that were cited. */
  readonly sourcesFound: { readonly right: number; readonly of: number };
  readonly answeredButShouldRefuse: readonly string[];
  readonly refusedButShouldAnswer: readonly string[];
  readonly wrongReason: readonly string[];
  readonly latencyMs: { readonly median: number; readonly max: number };
}
export function scoreSuite(rows: readonly Row[], script: (q: Question) => readonly string[] = (q) => q.script.flatMap((c) => c.quotes)): Score {
  let right = 0, cited = 0, found = 0, wanted = 0;
  const wrong = { answered: [] as string[], refused: [] as string[], reason: [] as string[] };
  for (const { question: q, answer: a } of rows) {
    if (q.expect.status === "refused") {
      if (a.status === "answered") wrong.answered.push(q.id);
      else if (a.reason !== q.expect.reason) wrong.reason.push(`${q.id}: ${a.reason}`);
      continue;
    }
    wanted += q.expect.sources.length;
    if (a.status === "refused") { wrong.refused.push(`${q.id}: ${a.reason}`); continue; }
    const citations = a.claims.flatMap((c) => c.citations), paths = new Set(q.expect.sources.map((s) => s.key.split("#")[0]));
    cited += citations.length;
    right += citations.filter((c) => paths.has(c.span.path) && script(q).includes(c.quote)).length;
    found += q.expect.sources.filter((s) => citations.some((c) => c.span.path === s.key.split("#")[0] && c.quote.includes(s.line))).length;
  }
  const times = rows.map((r) => r.latencyMs).sort((a, b) => a - b);
  return {
    questions: rows.length, citationPrecision: { right, of: cited }, sourcesFound: { right: found, of: wanted }, answeredButShouldRefuse: wrong.answered, refusedButShouldAnswer: wrong.refused, wrongReason: wrong.reason,
    latencyMs: { median: times[Math.floor(times.length / 2)] ?? 0, max: times.at(-1) ?? 0 },
  };
}

/** Share of expected declarations among the first `k` hits, asked without naming a symbol. */
export function recallAt(k: number, retrieval: RetrievalPort, scope: { principal: string; project: string; commit: string }, questions: readonly Question[] = SUITE): { found: readonly string[]; missed: readonly string[] } {
  const found: string[] = [], missed: string[] = [];
  for (const q of questions) {
    if (q.plain === null || q.expect.status !== "answered") continue;
    const hits = retrieval.query({ ...scope, purpose: "retrieval", text: q.plain, limit: k }).hits.slice(0, k);
    for (const s of new Map(q.expect.sources.map((x) => [x.key, x])).values()) (hits.some((h) => h.locator.source === s.key.split("#")[0] && h.text.includes(s.line)) ? found : missed).push(`${q.id}: ${s.key}`);
  }
  return { found, missed };
}
