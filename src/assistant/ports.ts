/**
 * What the assistant needs from retrieval (#10) and inference (#11), stated by
 * shape. `RetrievalEngine` and `Gateway` fit as they are. Neither port can
 * write, run a command or open a path.
 */
export interface Locator { readonly source: string; readonly startLine: number | null; readonly endLine: number | null; readonly revision: string }
export interface Hit { readonly kind: string; readonly text: string; readonly locator: Locator; readonly alsoAt: readonly Locator[]; readonly version: string; readonly disputed: boolean }
export interface RetrievalPort {
  /** "Nothing found" and "found but not allowed" must be the same answer. */
  query(query: { principal: string; project: string; purpose: "retrieval"; text: string; commit: string; limit?: number; /** Only source is cited, so only source is asked for. A claim that scores well says nothing about the source beside it. */ filter?: { readonly kind: "symbol" } }):
    { readonly status: "found"; /** "weak" hits are places to read, not enough to answer from. */ readonly support: "sufficient" | "weak"; readonly hits: readonly Hit[] } | { readonly status: "insufficient-evidence"; readonly hits: readonly [] };
}
export interface InferencePort {
  generate(input: { readonly prompt: string; readonly output: { readonly kind: "json"; readonly schema: { readonly [key: string]: unknown } }; readonly maxOutputTokens: number; readonly maxWallMs: number }):
    Promise<{ readonly ok: true; readonly output: { readonly kind: string; readonly value?: unknown } } | { readonly ok: false; readonly code: string }>;
}
