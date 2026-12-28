/**
 * What the product's own documents, workflows and settings say about a question.
 * They come apart from code: a sentence in a document is no evidence of what the
 * code does, so the assistant never cites one and a plan can't rest on one alone.
 */
import type { SymbolIndex } from "../index/index.ts";
import { Refusal } from "../product/index.ts";
import type { Answer, Query } from "../retrieval/engine.ts";
import { unanswerable } from "./question.ts";

export interface Page { readonly text: string; readonly source: string }
/** Nothing when the hits hold too little of the question, or when it asks for what no file can say. */
export function documentsFrom(engine: { query(q: Query): Answer }, index: Pick<SymbolIndex, "commit" | "resolveSpan">, scope: { readonly principal: string; readonly project: string }, limit = 5): (question: string) => Page[] {
  return (question) => {
    if (!question.trim() || unanswerable(question) !== null) return [];
    const answer = engine.query({ ...scope, purpose: "retrieval", commit: index.commit, text: question.slice(0, 4_000), limit, filter: { kind: "section" } });
    if (answer.status !== "found" || answer.support !== "sufficient") return [];
    return answer.hits.flatMap((hit) => {
      const { source: path, revision: blob, startLine, endLine } = hit.locator;
      if (hit.kind !== "section" || hit.version !== index.commit || startLine === null || endLine === null) return [];
      try { if (index.resolveSpan({ commit: index.commit, path, blob, startLine, endLine }) !== hit.text) return []; } catch (error) { if (error instanceof Refusal) return []; throw error; }
      return [{ text: hit.text, source: `${path}:${startLine}-${endLine}@${index.commit}` }];
    });
  };
}
