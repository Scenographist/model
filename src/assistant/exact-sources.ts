import type { RetrievalSymbol } from "../index/index.ts";
import type { Hit, RetrievalPort } from "./ports.ts";

/**
 * A list of approved sources that answers to an exact `path#name` and to
 * nothing else. For demos and tests: search, policy and admission are
 * `RetrievalEngine` (#10).
 */
export function exactSources(records: readonly RetrievalSymbol[], scope: { readonly principal: string; readonly project: string; readonly mayRead: (path: string) => boolean }): RetrievalPort {
  const byKey = new Map<string, Hit[]>();
  for (const r of records) {
    const key = `${r.path}#${r.symbol}`, hit: Hit = { kind: "symbol", text: r.text, locator: { source: r.path, startLine: r.startLine, endLine: r.endLine, revision: r.blob }, alsoAt: [], version: r.commit, disputed: false };
    byKey.set(key, [...(byKey.get(key) ?? []), hit]);
  }
  return {
    query({ principal, project, text, commit, limit = 5 }) {
      const hits = principal === scope.principal && project === scope.project ? (byKey.get(text) ?? []).filter((h) => h.version === commit && scope.mayRead(h.locator.source)).slice(0, limit) : [];
      return hits.length ? { status: "found", support: "sufficient", hits } : { status: "insufficient-evidence", hits: [] };
    },
  };
}
